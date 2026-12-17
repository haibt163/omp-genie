import * as fs from "node:fs/promises";
import * as path from "node:path";
import { citationMatchesQuote, MAX_FILE_BYTES, isDeniedRelativePath, resolveProjectRealPath } from "./evidence.ts";
import { sanitizeText } from "./sanitize.ts";
import type { CandidateInput, EvidenceSummary } from "./types.ts";

/** Lines of context on each side of a verified citation. */
export const CONTEXT_WINDOW_LINES = 3;
/** Hard cap for one context window after sanitisation. */
export const MAX_CONTEXT_WINDOW_CHARS = 600;
/** Hard cap for all context windows of one observation. */
export const MAX_CONTEXT_CHARS_PER_CANDIDATE = 1_200;

export interface EvidenceWindow {
	path: string;
	startLine: number;
	endLine: number;
	text: string;
}

function insideProject(cwd: string, absolute: string): string | undefined {
	const relative = path.relative(cwd, absolute);
	if (relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
		return undefined;
	}
	return relative.replaceAll("\\", "/");
}

/**
 * Build a small, sanitised window around each locally verified file citation.
 * Only citations checked as `verified` or `range_only` are eligible; denied
 * paths, unreadable files, and oversized files are skipped. The quote itself
 * is sent separately by the triage state.
 */
export async function buildEvidenceWindows(
	cwd: string,
	candidates: readonly CandidateInput[],
	summaries: readonly EvidenceSummary[],
): Promise<Map<string, EvidenceWindow[]>> {
	const result = new Map<string, EvidenceWindow[]>();
	for (let index = 0; index < candidates.length; index += 1) {
		const candidate = candidates[index];
		const summary = summaries[index];
		if (candidate === undefined || summary === undefined) continue;
		const windows: EvidenceWindow[] = [];
		const seen = new Set<string>();
		let used = 0;
		for (let itemIndex = 0; itemIndex < candidate.evidence.length; itemIndex += 1) {
			const item = candidate.evidence[itemIndex];
			const check = summary.checks[itemIndex];
			if (item === undefined || check === undefined) continue;
			if (check.check !== "verified" && check.check !== "range_only") continue;
			if (item.kind !== "file" || item.path === undefined || item.startLine === undefined || item.endLine === undefined) {
				continue;
			}
			const absolute = path.resolve(cwd, item.path);
			const relative = insideProject(cwd, absolute);
			if (relative === undefined || isDeniedRelativePath(relative)) continue;
			let text: string;
			try {
				const target = await resolveProjectRealPath(cwd, absolute);
				if (isDeniedRelativePath(target.relative)) continue;
				const stat = await fs.stat(target.real);
				if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
				const buffer = await fs.readFile(target.real);
				if (buffer.byteLength > MAX_FILE_BYTES || buffer.includes(0)) continue;
				text = buffer.toString("utf8");
			} catch {
				continue;
			}
			const lines = text.split(/\r?\n/u);
			if (item.endLine > lines.length) continue;
			if (item.quote !== undefined && !citationMatchesQuote(lines, item.startLine, item.endLine, item.quote)) continue;
			const startLine = Math.max(1, item.startLine - CONTEXT_WINDOW_LINES);
			const endLine = Math.min(lines.length, item.endLine + CONTEXT_WINDOW_LINES);
			if (startLine > endLine) continue;
			const key = `${relative}:${startLine}-${endLine}`;
			if (seen.has(key)) continue;
			const raw = lines.slice(startLine - 1, endLine).join("\n");
			const clean = sanitizeText(raw).text.trim();
			if (clean === "") continue;
			const clipped =
				clean.length > MAX_CONTEXT_WINDOW_CHARS
					? `${clean.slice(0, MAX_CONTEXT_WINDOW_CHARS - 1)}…`
					: clean;
			if (used + clipped.length > MAX_CONTEXT_CHARS_PER_CANDIDATE) break;
			used += clipped.length;
			seen.add(key);
			windows.push({ path: relative, startLine, endLine, text: clipped });
		}
		if (windows.length > 0) result.set(candidate.id, windows);
	}
	return result;
}
