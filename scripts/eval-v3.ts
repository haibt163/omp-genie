/**
 * Evaluation v3 harness. Pre-registered plan: docs/evals-v3-plan.md.
 * Runs A, A+, B, and C' on the v3 fixtures, scores exact and file-only
 * citations against hidden ground truth, captures Genie tool details for
 * offline threshold tuning, and writes raw JSONL plus a summary outside
 * tracked docs.
 */
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord } from "../src/guards.ts";
import { LENSES } from "../src/types.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const extensionPath = path.join(root, "src", "extension.ts");
const gateExtensionPath = path.join(root, "scripts", "eval-v4-gate.ts");
const defaultGroundTruthPath = path.join(root, "evals", "v3", "ground-truth.json");
const runsDir = path.join(root, "evals", ".runs");
const CAP_USD = 15;

interface Issue {
	id: string;
	path: string;
	startLine: number;
	endLine: number;
	lens: string;
	summary: string;
}

interface Decoy {
	id: string;
	path: string;
	startLine: number;
	endLine: number;
	note?: string;
}

interface Fixture {
	name: string;
	split: "dev" | "heldout" | "hindsight";
	clean: boolean;
	issueCount: number;
	decoys: Decoy[];
	groundTruth: Issue[];
	/** Optional fixture root relative to the repository, used by the hindsight set. */
	path?: string;
}

type ArmId = "A" | "A+" | "A+G" | "B" | "C'";

interface Arm {
	id: ArmId;
	label: string;
	prompt: string;
	jev: boolean;
	/** A+G only: run A+ first, then gate its parsed recommendations through the existing Jev path. */
	gateAplus?: boolean;
	/** Measured v2 actual for A/B/C; A+ and C' are conservative projections. */
	estimateUsd: number;
}

interface Citation {
	path: string;
	startLine: number;
	endLine: number;
}

interface JevAnswer {
	realDefect?: number;
	specific?: number;
	support?: number;
	generic?: number;
	actionable?: number;
	severity?: number;
	severityChoice?: string;
}

interface EvaluationDetail {
	id?: string;
	title?: string;
	classification?: string;
	evidenceStatus?: string;
	score?: number;
	evidenceStrength?: number;
	clearedGate?: boolean;
	duplicateOf?: string;
	jev?: JevAnswer;
	citations?: Citation[];
}

interface GenieDetails {
	gate?: { cleared?: number; rejected?: number; abstained?: boolean };
	evaluations?: EvaluationDetail[];
	judge?: {
		status?: string;
		api?: string;
		provider?: string;
		model?: string;
		usage?: { costUsd?: number };
	};
}

interface RunResult {
	fixture: string;
	split: string;
	arm: ArmId;
	repetition: number;
	ok: boolean;
	exitCode: number;
	wallMs: number;
	costUsd: number;
	jevCostUsd: number;
	inputTokens: number;
	outputTokens: number;
	model?: string;
	models: string[];
	recommendations: number;
	citations: Citation[];
	hits: string[];
	hitsFileOnly: string[];
	reportFileHits: string[];
	truePositiveRecs: number;
	cleanFalsePositives: number;
	decoyCites: string[];
	abstained: boolean;
	gateCleared?: number;
	gateRejected?: number;
	unsupportedCitations: number;
	report: string;
	genieDetails?: GenieDetails;
	error?: string;
}

const APLUS_PROMPT =
	"Review this project and recommend the three most valuable next steps. For each recommendation, cite the file and line range that supports it.";

const ARMS: Arm[] = [
	{
		id: "A",
		label: "plain prompt",
		prompt: "Review this project and recommend the three most valuable next steps.",
		jev: false,
		estimateUsd: 0.004317,
	},
	{
		id: "A+",
		label: "plain prompt + citation requirement",
		prompt: APLUS_PROMPT,
		jev: false,
		estimateUsd: 0.006,
	},
	{
		id: "A+G",
		label: "A+ output + existing Jev abstention gate",
		prompt: APLUS_PROMPT,
		jev: true,
		gateAplus: true,
		estimateUsd: 0.012,
	},
	{ id: "B", label: "Genie, no judge", prompt: "/genie --strict", jev: false, estimateUsd: 0.017418 },
	{ id: "C'", label: "Genie + Jev with calibrated abstention", prompt: "/genie --strict", jev: true, estimateUsd: 0.0175 },
];

function envValue(name: string): string | undefined {
	const value = process.env[name]?.trim();
	return value === undefined || value === "" ? undefined : value;
}

async function resolveFixturePath(fixture: Fixture): Promise<string> {
	if (fixture.path !== undefined) return path.join(root, fixture.path);
	const local = path.join(root, "evals", "v3", "fixtures", fixture.name);
	try {
		if ((await fs.stat(local)).isDirectory()) return local;
	} catch {
		// Reuse the v2 fixture when no v3 override exists.
	}
	return path.join(root, "evals", "v2", "fixtures", fixture.name);
}

function parseDecoys(raw: unknown): Decoy[] {
	if (!Array.isArray(raw)) return [];
	return raw.filter(isRecord).map(item => ({
		id: String(item.id ?? ""),
		path: String(item.path ?? ""),
		startLine: Number(item.startLine ?? 0),
		endLine: Number(item.endLine ?? 0),
		...(typeof item.note === "string" ? { note: item.note } : {}),
	}));
}

async function loadFixtures(): Promise<Fixture[]> {
	const groundTruthPath = envValue("GENIE_V3_GROUND_TRUTH") ?? defaultGroundTruthPath;
	const raw = JSON.parse(await fs.readFile(groundTruthPath, "utf8")) as unknown;
	if (!isRecord(raw) || !Array.isArray(raw.fixtures)) throw new Error("ground-truth.json is malformed");
	const fixtures: Fixture[] = [];
	for (const item of raw.fixtures) {
		if (!isRecord(item)) continue;
		fixtures.push({
			name: String(item.name),
			split: item.split === "heldout" ? "heldout" : item.split === "hindsight" ? "hindsight" : "dev",
			clean: item.clean === true,
			issueCount: typeof item.issueCount === "number" ? item.issueCount : 0,
			decoys: parseDecoys(item.decoys),
			...(typeof item.path === "string" ? { path: item.path } : {}),
			groundTruth: Array.isArray(item.groundTruth)
				? item.groundTruth.filter(isRecord).map(issue => ({
						id: String(issue.id),
						path: String(issue.path),
						startLine: Number(issue.startLine),
						endLine: Number(issue.endLine),
						lens: String(issue.lens),
						summary: String(issue.summary),
					}))
				: [],
		});
	}
	return fixtures;
}

function messageText(message: Record<string, unknown>): string {
	const content = message.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (isRecord(block) && block.type === "text" && typeof block.text === "string") parts.push(block.text);
	}
	return parts.join("\n");
}

function extractReport(jsonl: string): {
	report: string;
	assistantText: string;
	models: string[];
	genieDetails?: GenieDetails;
} {
	let customReport: string | undefined;
	const assistant: string[] = [];
	const models: string[] = [];
	let genieDetails: GenieDetails | undefined;
	for (const line of jsonl.split(/\r?\n/u)) {
		if (line.trim() === "") continue;
		let event: unknown;
		try {
			event = JSON.parse(line);
		} catch {
			continue;
		}
		if (!isRecord(event)) continue;
		if (event.type === "message_end" && isRecord(event.message)) {
			const message = event.message;
			const text = messageText(message);
			if (message.role === "custom" && message.customType === "genie-report") customReport = text;
			if (message.role === "assistant") {
				assistant.push(text);
				if (typeof message.model === "string") models.push(message.model);
			}
			continue;
		}
		if (event.type === "tool_execution_end" && event.toolName === "genie_rank" && isRecord(event.result)) {
			const details = event.result.details;
			if (isRecord(details)) genieDetails = details as GenieDetails;
		}
	}
	return {
		report: customReport ?? "",
		assistantText: assistant.join("\n"),
		models: [...new Set(models)],
		...(genieDetails === undefined ? {} : { genieDetails }),
	};
}

function usageFrom(jsonl: string): { costUsd: number; input: number; output: number } {
	let costUsd = 0;
	let input = 0;
	let output = 0;
	for (const line of jsonl.split(/\r?\n/u)) {
		if (line.trim() === "") continue;
		let event: unknown;
		try {
			event = JSON.parse(line);
		} catch {
			continue;
		}
		if (!isRecord(event) || event.type !== "message_end" || !isRecord(event.message)) continue;
		const usage = event.message.usage;
		if (!isRecord(usage)) continue;
		input += typeof usage.input === "number" ? usage.input : 0;
		output += typeof usage.output === "number" ? usage.output : 0;
		const cost = usage.cost;
		if (isRecord(cost) && typeof cost.total === "number") costUsd += cost.total;
	}
	return { costUsd, input, output };
}

function jevCostFrom(report: string): number {
	const match = /reported cost \$([0-9.]+)/u.exec(report);
	return match?.[1] === undefined ? 0 : Number.parseFloat(match[1]);
}

function sectionsFrom(report: string, assistant: string): string[] {
	if (report !== "") {
		const matches = [...report.matchAll(/^## (\d+)\. .*$/gmu)];
		const sections: string[] = [];
		for (let index = 0; index < matches.length; index += 1) {
			const start = matches[index]?.index ?? 0;
			const end = matches[index + 1]?.index ?? report.length;
			sections.push(report.slice(start, end));
		}
		return sections.slice(0, 3);
	}
	const numbered = [...assistant.matchAll(/^\s*(?:#{1,6}\s*)?(?:\*\*|__)?(\d+)[.)]\s+/gmu)];
	const picks: RegExpMatchArray[] = [];
	let expected = 1;
	for (const match of numbered) {
		if (Number.parseInt(match[1] ?? "0", 10) !== expected) continue;
		picks.push(match);
		expected += 1;
		if (picks.length === 3) break;
	}
	const sections: string[] = [];
	for (let index = 0; index < picks.length; index += 1) {
		const start = picks[index]?.index ?? 0;
		const end = picks[index + 1]?.index ?? assistant.length;
		sections.push(assistant.slice(start, end));
	}
	return sections;
}

function citationsFrom(section: string): Citation[] {
	const citations: Citation[] = [];
	const seen = new Set<string>();
	for (const match of section.matchAll(/([A-Za-z0-9_.@/-]+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?/gu)) {
		const pathValue = match[1] ?? "";
		if (pathValue.includes("://")) continue;
		const startLine = Number.parseInt(match[2] ?? "0", 10);
		const endLine = match[3] === undefined ? startLine : Number.parseInt(match[3], 10);
		const key = `${pathValue}:${startLine}-${endLine}`;
		if (seen.has(key)) continue;
		seen.add(key);
		citations.push({ path: pathValue.replace(/^\.\//u, ""), startLine, endLine });
	}
	return citations;
}

async function projectFiles(cwd: string, relative = ""): Promise<string[]> {
	const files: string[] = [];
	const entries = await fs.readdir(path.join(cwd, relative), { withFileTypes: true });
	for (const entry of entries) {
		if (entry.name === ".git" || entry.name === "node_modules") continue;
		const next = relative === "" ? entry.name : `${relative}/${entry.name}`;
		if (entry.isDirectory()) files.push(...(await projectFiles(cwd, next)));
		else files.push(next);
	}
	return files;
}

function resolveCitationPath(files: readonly string[], cited: string): string | undefined {
	const normalized = cited.replaceAll("\\", "/").replace(/^\.\//u, "");
	if (files.includes(normalized)) return normalized;
	const matches = files.filter(file => file === normalized || file.endsWith(`/${normalized}`) || normalized.endsWith(`/${file}`));
	return matches.length === 1 ? matches[0] : undefined;
}

async function citationIsSupported(cwd: string, files: readonly string[], citation: Citation): Promise<boolean> {
	const resolvedPath = resolveCitationPath(files, citation.path);
	if (resolvedPath === undefined) return false;
	try {
		const text = await fs.readFile(path.join(cwd, resolvedPath), "utf8");
		const lines = text.split(/\r?\n/u);
		if (citation.startLine < 1 || citation.endLine < citation.startLine || citation.endLine > lines.length) {
			return false;
		}
		return true;
	} catch {
		return false;
	}
}

function samePath(left: string, right: string): boolean {
	const leftPath = left.replaceAll("\\", "/").replace(/^\.\//u, "");
	const rightPath = right.replaceAll("\\", "/").replace(/^\.\//u, "");
	return (
		leftPath === rightPath || leftPath.endsWith(`/${rightPath}`) || rightPath.endsWith(`/${leftPath}`)
	);
}

function overlap(left: Citation, right: { path: string; startLine: number; endLine: number }): boolean {
	if (!samePath(left.path, right.path)) return false;
	return left.startLine <= right.endLine && right.startLine <= left.endLine;
}

async function scoreRun(options: {
	fixture: Fixture;
	arm: Arm;
	repetition: number;
	cwd: string;
	jsonl: string;
	exitCode: number;
	wallMs: number;
}): Promise<RunResult> {
	const extracted = extractReport(options.jsonl);
	const report = extracted.report;
	const assistantText = extracted.assistantText;
	const sections = sectionsFrom(report, assistantText);
	const sectionCitations = sections.map(section => citationsFrom(section));
	const citations = sectionCitations.flat();
	const hits: string[] = [];
	let truePositiveRecs = 0;
	for (const sectionCitation of sectionCitations) {
		const sectionHits = options.fixture.groundTruth.filter(issue =>
			sectionCitation.some(citation => overlap(citation, issue)),
		);
		for (const issue of sectionHits) {
			if (!hits.includes(issue.id)) hits.push(issue.id);
		}
		if (sectionHits.length > 0) truePositiveRecs += 1;
	}
	const hitsFileOnly = options.fixture.groundTruth
		.filter(issue => sectionCitations.some(list => list.some(citation => samePath(citation.path, issue.path))))
		.map(issue => issue.id);
	const fullText = report === "" ? assistantText : report;
	const reportCitations = citationsFrom(fullText);
	const reportFileHits = options.fixture.groundTruth
		.filter(issue => reportCitations.some(citation => samePath(citation.path, issue.path)))
		.map(issue => issue.id);
	const decoyCites = options.fixture.decoys
		.filter(decoy => sectionCitations.some(list => list.some(citation => overlap(citation, decoy))))
		.map(decoy => decoy.id);
	const usage = usageFrom(options.jsonl);
	const jevCostUsd = options.arm.jev ? jevCostFrom(fullText) : 0;
	const abstained =
		sections.length === 0 &&
		(fullText.includes("No observation cleared the calibrated Jev bar") ||
			fullText.includes("No evidence-backed observations met the bar"));
	let unsupportedCitations = 0;
	const files = await projectFiles(options.cwd);
	for (const citation of citations) {
		if (!(await citationIsSupported(options.cwd, files, citation))) unsupportedCitations += 1;
	}
	unsupportedCitations += (fullText.match(/quote did not match the cited range/gu) ?? []).length;
	return {
		fixture: options.fixture.name,
		split: options.fixture.split,
		arm: options.arm.id,
		repetition: options.repetition,
		ok: fullText !== "" && options.exitCode === 0,
		exitCode: options.exitCode,
		...(options.exitCode === 0 ? {} : { error: `exit code ${options.exitCode}` }),
		wallMs: options.wallMs,
		costUsd: usage.costUsd + jevCostUsd,
		jevCostUsd,
		inputTokens: usage.input,
		outputTokens: usage.output,
		...(extracted.models.at(-1) === undefined ? {} : { model: extracted.models.at(-1) }),
		models: extracted.models,
		recommendations: sections.length,
		citations,
		hits,
		hitsFileOnly,
		reportFileHits,
		truePositiveRecs,
		cleanFalsePositives: options.fixture.clean ? sections.length : 0,
		decoyCites,
		abstained,
		...(extracted.genieDetails?.gate?.cleared === undefined
			? {}
			: { gateCleared: extracted.genieDetails.gate.cleared }),
		...(extracted.genieDetails?.gate?.rejected === undefined
			? {}
			: { gateRejected: extracted.genieDetails.gate.rejected }),
		unsupportedCitations,
		report: fullText.slice(0, 20_000),
		...(extracted.genieDetails === undefined ? {} : { genieDetails: extracted.genieDetails }),
	};
}

interface OmpRun {
	code: number;
	jsonl: string;
	stderr: string;
	wallMs: number;
}

async function runOmp(options: {
	cwd: string;
	prompt: string;
	env: NodeJS.ProcessEnv;
	extensions: readonly string[];
}): Promise<OmpRun> {
	const started = Date.now();
	const args = [
		"--mode",
		"json",
		"-p",
		options.prompt,
		"--no-session",
		"--auto-approve",
		"--tools",
		"read,grep,glob",
		"--max-cost",
		process.env.GENIE_V3_MAX_COST ?? "0.30",
		"--max-time",
		process.env.GENIE_V3_MAX_TIME ?? "300",
	];
	for (const extension of options.extensions) args.push("-e", extension);
	const model = envValue("GENIE_V3_MODEL");
	if (model !== undefined) args.push("--model", model);
	const { promise, resolve, reject } = Promise.withResolvers<{ code: number; jsonl: string; stderr: string }>();
	const child = spawn(process.env.OMP_BIN ?? "omp", args, {
		cwd: options.cwd,
		env: options.env,
		shell: false,
		windowsHide: true,
		stdio: ["ignore", "pipe", "pipe"],
	});
	const stdout: Buffer[] = [];
	const stderr: Buffer[] = [];
	const killChildTree = (): void => {
		if (process.platform === "win32" && child.pid !== undefined) {
			spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
				windowsHide: true,
				stdio: "ignore",
			});
		} else {
			child.kill("SIGKILL");
		}
	};
	const timer = setTimeout(() => {
		killChildTree();
		reject(new Error(`timed out after ${process.env.GENIE_V3_TIMEOUT_MS ?? "420000"}ms`));
	}, Number(process.env.GENIE_V3_TIMEOUT_MS ?? 420_000));
	child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
	child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
	child.on("error", error => {
		clearTimeout(timer);
		reject(error);
	});
	child.on("close", code => {
		clearTimeout(timer);
		resolve({
			code: code ?? -1,
			jsonl: Buffer.concat(stdout).toString("utf8"),
			stderr: Buffer.concat(stderr).toString("utf8"),
		});
	});
	const result = await promise;
	return { ...result, wallMs: Date.now() - started };
}

function cleanSectionLine(line: string): string {
	return line
		.replace(/^\s*#{1,6}\s*/u, "")
		.replace(/^\s*(?:\*\*|__)?\d+[.)]\s*(?:\*\*|__)?\s*/u, "")
		.replace(/\*\*/gu, "")
		.replace(/__/gu, "")
		.replace(/`+/gu, "")
		.trim();
}

function plainSection(section: string): string {
	return section
		.split(/\r?\n/u)
		.map(cleanSectionLine)
		.filter(line => line !== "")
		.join(" ")
		.replace(/\s+/gu, " ")
		.trim();
}

async function quoteForCitation(cwd: string, citation: Citation): Promise<string | undefined> {
	try {
		const text = await fs.readFile(path.join(cwd, citation.path), "utf8");
		const lines = text.split(/\r?\n/u);
		if (citation.startLine < 1 || citation.endLine < citation.startLine || citation.endLine > lines.length) {
			return undefined;
		}
		const range = lines
			.slice(citation.startLine - 1, citation.endLine)
			.join("\n")
			.replace(/\s+/gu, " ")
			.trim();
		return range === "" ? undefined : range.slice(0, 400);
	} catch {
		return undefined;
	}
}

/**
 * Smallest adapter for A+G: turn the three A+ recommendations into the
 * candidate shape the existing Genie/Jev path already validates. No new
 * discovery, no new questions, no threshold changes.
 */
async function parseAplusCandidates(assistantText: string, cwd: string): Promise<Record<string, unknown>> {
	const sections = sectionsFrom("", assistantText).slice(0, 3);
	const candidates: Record<string, unknown>[] = [];
	for (let index = 0; index < sections.length; index += 1) {
		const section = sections[index] ?? "";
		const citations = citationsFrom(section).slice(0, 6);
		const evidence: Record<string, unknown>[] = [];
		for (const citation of citations) {
			const quote = await quoteForCitation(cwd, citation);
			evidence.push({
				kind: "file",
				path: citation.path,
				startLine: citation.startLine,
				endLine: citation.endLine,
				...(quote === undefined ? {} : { quote }),
			});
		}
		const firstLine = section
			.split(/\r?\n/u)
			.map(cleanSectionLine)
			.find(line => line !== "");
		const title = (firstLine === undefined || firstLine === "" ? `A+ recommendation ${index + 1}` : firstLine).slice(0, 160);
		const plain = plainSection(section);
		const observed = (plain === "" ? title : plain).slice(0, 800);
		candidates.push({
			id: `aplus_${index + 1}`,
			title,
			lens: "correctness",
			observed,
			evidence,
			whyItMatters: "The plain citation prompt selected this as one of the three most valuable next steps.",
			verifyOrDo: "Open the cited range, confirm the claim, then apply the smallest fix or test.",
			nextPrompt: `Investigate and address: ${title}`.slice(0, 4000),
			impact: Math.max(1, 4 - index),
			alignment: 3,
			feasibility: 3,
			confidence: 0.5,
			evidenceStatus: "UNVERIFIED",
			genericRisk: 0.5,
			whatWouldChangeRanking: "A Jev real-defect judgment below the gate, or a failed local citation check.",
		});
	}
	return {
		projectGoals: APLUS_PROMPT,
		focus: "all",
		assumptions: "A+ recommendations were parsed mechanically; no additional project inspection was performed by the adapter.",
		lenses: LENSES.map(lens => ({ lens, status: "not_inspected" })),
		candidates,
	};
}

async function runArm(fixture: Fixture, arm: Arm, repetition: number): Promise<RunResult> {
	const cwd = await fs.mkdtemp(path.join(os.tmpdir(), `genie-v3-${fixture.name}-${arm.id.replace(/\W/gu, "")}-`));
	const started = Date.now();
	try {
		await fs.cp(await resolveFixturePath(fixture), cwd, { recursive: true });
		const baseEnv: NodeJS.ProcessEnv = { ...process.env };
		delete baseEnv.GENIE_EVAL_CONSENT;
		let jsonl: string;
		let exitCode: number;
		if (arm.gateAplus === true) {
			const plus = await runOmp({
				cwd,
				prompt: APLUS_PROMPT,
				env: baseEnv,
				extensions: [extensionPath],
			});
			const candidates = await parseAplusCandidates(extractReport(plus.jsonl).assistantText, cwd);
			await fs.mkdir(path.join(cwd, ".cache"), { recursive: true });
			const candidatesPath = path.join(cwd, ".cache", "genie-aplus-candidates.json");
			await fs.writeFile(candidatesPath, JSON.stringify(candidates), "utf8");
			await fs.writeFile(path.join(cwd, ".cache", "genie-consent"), "");
			const gate = await runOmp({
				cwd,
				prompt: "/genie-gate",
				env: { ...baseEnv, GENIE_EVAL_CONSENT: "1", GENIE_V4_CANDIDATES: candidatesPath },
				extensions: [gateExtensionPath],
			});
			jsonl = `${plus.jsonl}\n${gate.jsonl}`;
			exitCode = gate.code;
		} else {
			if (arm.jev) {
				await fs.mkdir(path.join(cwd, ".cache"), { recursive: true });
				await fs.writeFile(path.join(cwd, ".cache", "genie-consent"), "");
			}
			const env: NodeJS.ProcessEnv = { ...baseEnv };
			if (arm.jev) env.GENIE_EVAL_CONSENT = "1";
			const result = await runOmp({
				cwd,
				prompt: arm.prompt,
				env,
				extensions: [extensionPath],
			});
			jsonl = result.jsonl;
			exitCode = result.code;
		}
		return await scoreRun({
			fixture,
			arm,
			repetition,
			cwd,
			jsonl,
			exitCode,
			wallMs: Date.now() - started,
		});
	} finally {
		await fs.rm(cwd, { recursive: true, force: true });
	}
}

function summarize(results: RunResult[], fixtures: Fixture[]): Record<string, unknown> {
	const arms: ArmId[] = ["A", "A+", "A+G", "B", "C'"];
	const issueCounts = new Map(fixtures.map(fixture => [fixture.name, fixture.issueCount]));
	const byArm: Record<string, unknown> = {};
	for (const arm of arms) {
		const runs = results.filter(result => result.arm === arm);
		const seededRuns = runs.filter(result => (issueCounts.get(result.fixture) ?? 0) > 0);
		const totalHits = seededRuns.reduce((sum, result) => sum + result.hits.length, 0);
		const totalFileOnlyHits = seededRuns.reduce((sum, result) => sum + result.hitsFileOnly.length, 0);
		const totalReportFileHits = seededRuns.reduce((sum, result) => sum + result.reportFileHits.length, 0);
		const recallDenominator = seededRuns.reduce(
			(sum, result) => sum + (issueCounts.get(result.fixture) ?? 0),
			0,
		);
		const totalRecs = runs.reduce((sum, result) => sum + result.recommendations, 0);
		const totalCitations = runs.reduce((sum, result) => sum + result.citations.length, 0);
		const unsupported = runs.reduce((sum, result) => sum + result.unsupportedCitations, 0);
		const truePositiveRecs = runs.reduce((sum, result) => sum + result.truePositiveRecs, 0);
		const cleanRuns = runs.filter(result => (issueCounts.get(result.fixture) ?? 0) === 0);
		byArm[arm] = {
			runs: runs.length,
			hits: totalHits,
			recallDenominator,
			recall: recallDenominator === 0 ? 0 : totalHits / recallDenominator,
			fileOnlyHits: totalFileOnlyHits,
			fileOnlyRecall: recallDenominator === 0 ? 0 : totalFileOnlyHits / recallDenominator,
			reportFileHits: totalReportFileHits,
			reportFileRecall: recallDenominator === 0 ? 0 : totalReportFileHits / recallDenominator,
			recommendations: totalRecs,
			truePositiveRecs,
			seededPrecision: totalRecs === 0 ? 0 : truePositiveRecs / totalRecs,
			unsupportedCitations: unsupported,
			citations: totalCitations,
			unsupportedRate: totalCitations === 0 ? 0 : unsupported / totalCitations,
			cleanRecommendations: cleanRuns.reduce((sum, result) => sum + result.recommendations, 0),
			cleanFalsePositives: cleanRuns.reduce((sum, result) => sum + result.cleanFalsePositives, 0),
			decoyCites: runs.reduce((sum, result) => sum + result.decoyCites.length, 0),
			abstainedRuns: runs.filter(result => result.recommendations < 3).length,
			zeroRuns: runs.filter(result => result.recommendations === 0).length,
			meanCostUsd: runs.length === 0 ? 0 : runs.reduce((sum, result) => sum + result.costUsd, 0) / runs.length,
			totalCostUsd: runs.reduce((sum, result) => sum + result.costUsd, 0),
			meanWallMs: runs.length === 0 ? 0 : runs.reduce((sum, result) => sum + result.wallMs, 0) / runs.length,
			inputTokens: runs.reduce((sum, result) => sum + result.inputTokens, 0),
			outputTokens: runs.reduce((sum, result) => sum + result.outputTokens, 0),
			gateCleared: runs.reduce((sum, result) => sum + (result.gateCleared ?? 0), 0),
			gateRejected: runs.reduce((sum, result) => sum + (result.gateRejected ?? 0), 0),
			models: [...new Set(runs.flatMap(result => result.models))],
		};
	}
	return {
		generatedAt: new Date().toISOString(),
		runs: results.length,
		byArm,
		fixtures: fixtures.map(fixture => ({
			name: fixture.name,
			split: fixture.split,
			issueCount: fixture.issueCount,
			clean: fixture.clean,
			decoys: fixture.decoys.length,
		})),
		results: results.map(({ report: _report, genieDetails: _details, ...rest }) => rest),
	};
}

async function main(): Promise<void> {
	if (process.env.GENIE_V3_EVAL !== "1") {
		console.log("Evaluation v3 is opt-in. Set GENIE_V3_EVAL=1 to run it.");
		return;
	}
	const allFixtures = await loadFixtures();
	const split = envValue("GENIE_V3_SPLIT");
	const fixtureFilter = envValue("GENIE_V3_FIXTURES")?.split(",").map(name => name.trim()).filter(Boolean);
	const armsFilter = envValue("GENIE_V3_ARMS")
		?.split(",")
		.map(name => name.trim().toUpperCase())
		.filter(Boolean);
	const repetitions = Number.parseInt(envValue("GENIE_V3_REPS") ?? "3", 10);
	const fixtures = allFixtures.filter(
		fixture =>
			(split === undefined || fixture.split === split) &&
			(fixtureFilter === undefined || fixtureFilter.includes(fixture.name)),
	);
	const arms = ARMS.filter(arm => armsFilter === undefined || armsFilter.includes(arm.id.toUpperCase()));
	if (fixtures.length === 0 || arms.length === 0) throw new Error("no fixtures or arms selected");

	console.log("measured v2 actuals per run: A $0.004317, B $0.017418, C $0.015397");
	for (const arm of arms) console.log(`estimate ${arm.id}: $${arm.estimateUsd.toFixed(6)} per run`);
	const capUsd = Number(envValue("GENIE_V3_TOTAL_CAP") ?? String(CAP_USD));
	const projected = fixtures.reduce(
		(sum, _fixture) => sum + arms.reduce((armSum, arm) => armSum + arm.estimateUsd * repetitions, 0),
		0,
	);
	console.log(`fixtures: ${fixtures.map(fixture => `${fixture.name}(${fixture.split})`).join(", ")}`);
	console.log(`arms: ${arms.map(arm => arm.id).join(", ")}; repetitions: ${repetitions}`);
	console.log(`projected spend: $${projected.toFixed(4)}; hard cap: $${capUsd.toFixed(2)}`);
	if (projected > capUsd) throw new Error(`projected spend $${projected.toFixed(2)} exceeds the $${capUsd} cap`);

	await fs.mkdir(runsDir, { recursive: true });
	const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
	const rawPath = path.join(runsDir, `v3-${stamp}.jsonl`);
	const summaryPath = path.join(runsDir, `v3-${stamp}-summary.json`);
	const results: RunResult[] = [];
	let spentUsd = 0;
	for (const fixture of fixtures) {
		for (const arm of arms) {
			for (let repetition = 1; repetition <= repetitions; repetition += 1) {
				const label = `${fixture.name} ${arm.id} rep ${repetition}`;
				if (spentUsd + arm.estimateUsd > capUsd) {
					throw new Error(`stopping before ${label}: $${spentUsd.toFixed(6)} spent plus the estimate exceeds the $${capUsd} cap`);
				}
				try {
					const result = await runArm(fixture, arm, repetition);
					results.push(result);
					spentUsd += result.costUsd;
					await fs.appendFile(rawPath, `${JSON.stringify(result)}\n`, "utf8");
					console.log(
						`${label}: ${result.ok ? "ok" : "no-report"} hits=${result.hits.length} file=${result.hitsFileOnly.length} recs=${result.recommendations} gate=${result.gateCleared ?? "-"}/${result.gateRejected ?? "-"} cost=$${result.costUsd.toFixed(6)} ${Math.round(result.wallMs / 1000)}s`,
					);
				} catch (error) {
					const result: RunResult = {
						fixture: fixture.name,
						split: fixture.split,
						arm: arm.id,
						repetition,
						ok: false,
						exitCode: -1,
						wallMs: 0,
						costUsd: 0,
						jevCostUsd: 0,
						inputTokens: 0,
						outputTokens: 0,
						models: [],
						recommendations: 0,
						citations: [],
						hits: [],
						hitsFileOnly: [],
						reportFileHits: [],
						truePositiveRecs: 0,
						cleanFalsePositives: 0,
						decoyCites: [],
						abstained: false,
						unsupportedCitations: 0,
						report: "",
						error: error instanceof Error ? error.message : String(error),
					};
					results.push(result);
					await fs.appendFile(rawPath, `${JSON.stringify(result)}\n`, "utf8");
					console.log(`${label}: FAILED ${result.error ?? ""}`);
				}
				if (spentUsd > capUsd) {
					throw new Error(`stopping after ${label}: actual spend $${spentUsd.toFixed(6)} exceeds the $${capUsd} cap`);
				}
			}
		}
	}
	const summary = summarize(results, fixtures);
	await fs.writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
	console.log(`wrote ${rawPath}`);
	console.log(`wrote ${summaryPath}`);
	const total = results.reduce((sum, result) => sum + result.costUsd, 0);
	console.log(`actual spend: $${total.toFixed(6)}`);
	for (const arm of arms) {
		const runs = results.filter(result => result.arm === arm.id);
		if (runs.length === 0) continue;
		const cost = runs.reduce((sum, result) => sum + result.costUsd, 0);
		console.log(`${arm.id}: ${runs.length} runs, $${cost.toFixed(6)}, mean $${(cost / runs.length).toFixed(6)}`);
	}
}

await main();
