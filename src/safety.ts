import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeniedRelativePath } from "./evidence.ts";
import { isRecord } from "./guards.ts";
import { FOCUS_AREAS, type Focus } from "./types.ts";

/**
 * The only project-facing tools Genie may activate. They read files and search
 * text; none of them starts a process, writes a file, loads an extension, or
 * calls a model.
 *
 * Deliberately absent: bash, eval, debug, task, lsp, find, web_search, write,
 * edit, ast_edit, github, checkpoint/rewind, MCP tools, and every extension
 * tool. `read` can open archives and databases in-process; it does not execute
 * project code.
 */
export const STATIC_TOOL_ALLOWLIST = ["read", "grep", "glob"] as const;

export const GENIE_TOOL = "genie_rank";

/**
 * Host-managed command tools that OMP may add beside the selected set. OMP
 * 19.2.1 adds `report_issue` in every mode; the deferred-change commands are
 * inert without write/edit tools. None of them runs a project script.
 */
export const HOST_SPECIAL_TOOLS: Readonly<Record<string, true>> = {
	resolve: true,
	reject: true,
	propose: true,
	report_issue: true,
	// Hidden host state/scratchpad tools. They do not start a process or write
	// project files; they may appear when goal mode or external thinking is on.
	goal: true,
	think: true,
	yield: true,
};

/**
 * Own-property check. A plain `HOST_SPECIAL_TOOLS[name]` lookup also returns
 * inherited `Object.prototype` members such as `constructor`, which would let
 * a tool by that name through the static-only guard.
 */
export function isHostSpecialTool(name: string): boolean {
	return Object.hasOwn(HOST_SPECIAL_TOOLS, name) && HOST_SPECIAL_TOOLS[name] === true;
}

export interface GenieArgs {
	focus: Focus;
}

export type GenieArgsResult =
	| { ok: true; value: GenieArgs }
	| { ok: false; error: string };

export function parseGenieArgs(args: string): GenieArgsResult {
	const tokens = args.trim().split(/\s+/u).filter(Boolean);
	let focus: Focus | undefined;
	for (const token of tokens) {
		const lower = token.toLowerCase();
		if (lower.startsWith("-")) {
			return { ok: false, error: `Unknown option: ${token}` };
		}
		if (focus !== undefined) {
			return { ok: false, error: "Use one focus at a time." };
		}
		if (lower === "all") {
			focus = "all";
		} else if ((FOCUS_AREAS as readonly string[]).includes(lower)) {
			focus = lower as Focus;
		} else {
			return {
				ok: false,
				error: `Unknown focus. Use one of: all, ${FOCUS_AREAS.join(", ")}`,
			};
		}
	}
	return { ok: true, value: { focus: focus ?? "all" } };
}

export function activeToolsForMode(): string[] {
	return [...STATIC_TOOL_ALLOWLIST, GENIE_TOOL];
}

export function isStaticTool(name: string): boolean {
	return (STATIC_TOOL_ALLOWLIST as readonly string[]).includes(name);
}

export function isExecutionCapableTool(name: string): boolean {
	return !isStaticTool(name) && name !== GENIE_TOOL && !isHostSpecialTool(name);
}

/**
 * Names that the host added despite the requested set. Anything outside the
 * explicit allowlist, Genie's own tool, and the verified host-managed command
 * tools makes the run fail closed: a host that cannot restrict execution must
 * not be treated as static-only.
 */
export function unexpectedActiveTools(active: readonly string[]): string[] {
	const allowed = new Set(activeToolsForMode());
	return active.filter(name => !allowed.has(name) && !isHostSpecialTool(name));
}

const PATH_ARG_TOOLS: Readonly<Record<string, true>> = {
	read: true,
	grep: true,
	glob: true,
};

function stripSelector(raw: string): string {
	let value = raw.trim();
	const archive = value.indexOf("!");
	if (archive > 0) value = value.slice(0, archive);
	return value.replace(/(?::(?:raw|\d+(?:[,-]\d*)?))+$/iu, "");
}

function isLocalPath(value: string): boolean {
	if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(value) && !/^[a-zA-Z]:[\\/]/u.test(value)) return false;
	return !value.startsWith("internal:") && !value.startsWith("mcp:");
}

function normalizeToolPath(raw: string): string {
	let value = raw;
	// OMP accepts these alternate spellings for local paths.
	if (/^:(?=[/\\~]|\.\.?[/\\]|[A-Za-z]:)/u.test(value)) value = value.slice(1);
	if (value.startsWith("@") && (path.win32.isAbsolute(value.slice(1)) || /^@~(?:[/\\]|$)/u.test(value))) {
		value = value.slice(1);
	}
	if (/^file:\/\//iu.test(value)) value = fileURLToPath(value);
	if (value.startsWith("~")) value = path.join(os.homedir(), value.slice(1));
	if (process.platform === "win32") value = value.replace(/^\/(?:mnt\/)?([A-Za-z])(?:\/|$)/u, "$1:/");
	return value;
}

function pathArgumentParts(raw: string): string[] {
	return raw
		.split(/[;,]/u)
		.map(part => normalizeToolPath(stripSelector(part)))
		.filter(part => part !== "");
}

function literalSearchPrefix(value: string): string {
	const wildcard = value.search(/[*?[{]/u);
	if (wildcard === -1) return value;
	const before = value.slice(0, wildcard);
	return before.slice(0, Math.max(before.lastIndexOf("/"), before.lastIndexOf("\\")) + 1);
}

function toolPathCandidates(toolName: string, input: Record<string, unknown>): string[] {
	const bases = typeof input.path === "string" ? pathArgumentParts(input.path) : [];
	const candidates = [...bases];
	if (toolName !== "read") candidates.push(...bases.map(literalSearchPrefix).filter(prefix => prefix !== ""));
	if (toolName === "glob" && typeof input.pattern === "string") {
		for (const raw of input.pattern.split(";")) {
			const prefix = literalSearchPrefix(normalizeToolPath(raw.trim()));
			if (prefix === "") continue;
			if (path.isAbsolute(prefix) || !isLocalPath(prefix) || bases.length === 0) {
				candidates.push(prefix);
			} else {
				for (const base of bases) {
					if (isLocalPath(base)) candidates.push(path.join(base, prefix));
				}
			}
		}
	}
	return [...new Set(candidates)];
}

/**
 * Why a static read/search tool call must be blocked before it runs, or
 * `undefined` when it may proceed. Local paths must stay inside the session
 * cwd and must not match the credential/secret path denylist already used for
 * cited evidence. `glob` patterns that name a denied basename are blocked too:
 * a listing of `.env*` still discloses which secrets exist.
 */
export function deniedToolInputReason(
	toolName: string,
	input: unknown,
	cwd: string,
): string | undefined {
	if (PATH_ARG_TOOLS[toolName] !== true || typeof input !== "object" || input === null) return undefined;
	const record = input as Record<string, unknown>;
	let candidates: string[];
	try {
		candidates = toolPathCandidates(toolName, record);
	} catch {
		return "the requested path could not be normalized";
	}
	for (const part of candidates) {
		if (!isLocalPath(part)) continue;
		const absolute = path.resolve(cwd, part);
		const relative = path.relative(cwd, absolute);
		const inside = relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
		if (!inside) return "the requested path is outside the project directory";
		if (isDeniedRelativePath(relative)) return "the requested path is a credential, secret, or excluded build path";
	}
	if (toolName === "glob" && typeof record.pattern === "string") {
		const segments = record.pattern
			.replaceAll("\\", "/")
			.split("/")
			.map(segment => segment.replaceAll(/[^A-Za-z0-9._-]/gu, ""))
			.filter(segment => segment !== "");
		if (segments.some(segment => isDeniedRelativePath(segment))) {
			return "the requested glob targets credentials, secrets, or an excluded build path";
		}
	}
	return undefined;
}

/**
 * Resolve explicit local paths before the tool runs. The lexical check above
 * catches denied names and `..` escapes; this catches symlink/junction aliases
 * that point into a denied directory or outside the project. Best-effort: a
 * link swapped after this check is outside the guarantee.
 */
export async function deniedToolInputReasonResolved(
	toolName: string,
	input: unknown,
	cwd: string,
): Promise<string | undefined> {
	const lexical = deniedToolInputReason(toolName, input, cwd);
	if (lexical !== undefined) return lexical;
	if (PATH_ARG_TOOLS[toolName] !== true || typeof input !== "object" || input === null) return undefined;
	const record = input as Record<string, unknown>;
	const candidates = toolPathCandidates(toolName, record);
	if (candidates.length === 0) return undefined;

	let realCwd: string;
	try {
		realCwd = await fs.realpath(cwd);
	} catch {
		return undefined;
	}
	for (const candidate of candidates) {
		if (!isLocalPath(candidate)) continue;
		const absolute = path.resolve(cwd, candidate);
		const relative = path.relative(cwd, absolute);
		const inside = relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
		if (!inside) return "the requested path is outside the project directory";
		let real: string;
		try {
			real = await fs.realpath(absolute);
		} catch {
			continue;
		}
		const realRelative = path.relative(realCwd, real);
		const realInside = realRelative === "" || (realRelative !== ".." && !realRelative.startsWith(`..${path.sep}`) && !path.isAbsolute(realRelative));
		if (!realInside) return "the requested path resolves outside the project directory";
		if (isDeniedRelativePath(realRelative)) return "the requested path resolves to a credential, secret, or excluded path";
	}
	return undefined;
}

/**
 * Remove denied directory entries from a `read` listing without withholding
 * the whole listing. The eval marker lives under `.cache`, which is denied;
 * the main model should not see it as project content.
 */
export function stripDeniedReadEntries(content: readonly string[]): string[] | undefined {
	let changed = false;
	const output = content.map(text => {
		const kept: string[] = [];
		let hiddenIndent: number | undefined;
		for (const line of text.split(/\r?\n/u)) {
			const entry = /^(\s*)-\s+(.+)$/u.exec(line);
			if (entry?.[1] !== undefined && entry[2] !== undefined) {
				const indent = entry[1].length;
				if (hiddenIndent !== undefined && indent > hiddenIndent) continue;
				hiddenIndent = undefined;
				// Native listings append size and age, or a directory slash and age.
				const name = entry[2].replace(/\s+\d+(?:\.\d+)?[KMG]?B(?:\s.*)?$/u, "").replace(/(?<=\/)\s+.*$/u, "");
				if (isDeniedRelativePath(stripSelector(name))) {
					changed = true;
					if (name.endsWith("/")) hiddenIndent = indent;
					continue;
				}
			}
			kept.push(line);
		}
		return kept.join("\n");
	});
	return changed ? output : undefined;
}

/**
 * Grep and glob can search a directory without naming every file. If their
 * result still mentions a denied path, withhold the whole result rather than
 * risk handing credential content to the main model.
 */
export function resultMentionsDeniedPath(toolName: string, content: readonly string[], details?: unknown): boolean {
	if (toolName !== "grep" && toolName !== "glob") return false;
	if (isRecord(details)) {
		if (Array.isArray(details.files) && details.files.some(file => typeof file === "string" && isDeniedRelativePath(file))) return true;
		if (Array.isArray(details.fileMatches) && details.fileMatches.some(match => isRecord(match) && typeof match.path === "string" && isDeniedRelativePath(match.path))) return true;
	}
	for (const text of content) {
		for (const rawLine of text.split(/\r?\n/u)) {
			const line = rawLine.trim();
			if (line === "") continue;
			if (toolName === "glob") {
				if (isDeniedRelativePath(stripSelector(line))) return true;
				continue;
			}
			const header = /^#\s+(.+)$/u.exec(line) ?? /^(.+?):\d+(?:-\d+)?:/u.exec(line);
			if (header?.[1] !== undefined && isDeniedRelativePath(stripSelector(header[1]))) return true;
		}
	}
	return false;
}
