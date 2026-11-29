/**
 * Evaluation v2 harness. Pre-registered plan: docs/evals-v2-plan.md.
 * Runs three arms on synthetic fixtures, scores citations against hidden
 * ground truth, and writes raw JSONL plus a summary outside tracked docs.
 */
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord } from "../src/guards.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const extensionPath = path.join(root, "src", "extension.ts");
const groundTruthPath = path.join(root, "evals", "v2", "ground-truth.json");
const runsDir = path.join(root, "evals", ".runs");
const CAP_USD = 15;
const PER_RUN_ESTIMATE = 0.0101;

interface Issue {
	id: string;
	path: string;
	startLine: number;
	endLine: number;
	lens: string;
	summary: string;
}

interface Fixture {
	name: string;
	split: "dev" | "heldout";
	clean: boolean;
	issueCount: number;
	decoys: string[];
	groundTruth: Issue[];
}

interface Arm {
	id: "A" | "B" | "C";
	label: string;
	prompt: string;
	jev: boolean;
}

interface Citation {
	path: string;
	startLine: number;
	endLine: number;
}

interface RunResult {
	fixture: string;
	split: string;
	arm: string;
	repetition: number;
	ok: boolean;
	exitCode: number;
	wallMs: number;
	costUsd: number;
	jevCostUsd: number;
	inputTokens: number;
	outputTokens: number;
	recommendations: number;
	citations: Citation[];
	hits: string[];
	truePositiveRecs: number;
	cleanFalsePositives: number;
	unsupportedCitations: number;
	report: string;
	error?: string;
}

const ARMS: Arm[] = [
	{
		id: "A",
		label: "plain prompt",
		prompt: "Review this project and recommend the three most valuable next steps.",
		jev: false,
	},
	{ id: "B", label: "Genie, no judge", prompt: "/genie --strict", jev: false },
	{ id: "C", label: "Genie + Jev", prompt: "/genie --strict", jev: true },
];

function envValue(name: string): string | undefined {
	const value = process.env[name]?.trim();
	return value === undefined || value === "" ? undefined : value;
}

async function loadFixtures(): Promise<Fixture[]> {
	const raw = JSON.parse(await fs.readFile(groundTruthPath, "utf8")) as unknown;
	if (!isRecord(raw) || !Array.isArray(raw.fixtures)) throw new Error("ground-truth.json is malformed");
	const fixtures: Fixture[] = [];
	for (const item of raw.fixtures) {
		if (!isRecord(item)) continue;
		fixtures.push({
			name: String(item.name),
			split: item.split === "heldout" ? "heldout" : "dev",
			clean: item.clean === true,
			issueCount: typeof item.issueCount === "number" ? item.issueCount : 0,
			decoys: Array.isArray(item.decoys) ? item.decoys.map(String) : [],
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

function extractReport(jsonl: string): { report: string; assistantText: string } {
	let customReport: string | undefined;
	const assistant: string[] = [];
	for (const line of jsonl.split(/\r?\n/u)) {
		if (line.trim() === "") continue;
		let event: unknown;
		try {
			event = JSON.parse(line);
		} catch {
			continue;
		}
		if (!isRecord(event) || event.type !== "message_end" || !isRecord(event.message)) continue;
		const message = event.message;
		const content = message.content;
		const parts: string[] = [];
		if (typeof content === "string") parts.push(content);
		else if (Array.isArray(content)) {
			for (const block of content) {
				if (isRecord(block) && block.type === "text" && typeof block.text === "string") parts.push(block.text);
			}
		}
		const text = parts.join("\n");
		if (message.role === "custom" && message.customType === "genie-report") customReport = text;
		if (message.role === "assistant") assistant.push(text);
	}
	return { report: customReport ?? "", assistantText: assistant.join("\n") };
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

function overlap(left: Citation, right: Issue): boolean {
	const leftPath = left.path.replaceAll("\\", "/").replace(/^\.\//u, "");
	const rightPath = right.path.replaceAll("\\", "/").replace(/^\.\//u, "");
	const samePath =
		leftPath === rightPath || leftPath.endsWith(`/${rightPath}`) || rightPath.endsWith(`/${leftPath}`);
	if (!samePath) return false;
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
	const { report, assistantText } = extractReport(options.jsonl);
	const sections = sectionsFrom(report, assistantText);
	const citations = sections.flatMap(section => citationsFrom(section));
	const hits: string[] = [];
	let truePositiveRecs = 0;
	for (const section of sections) {
		const sectionCitations = citationsFrom(section);
		const sectionHits = options.fixture.groundTruth.filter(issue =>
			sectionCitations.some(citation => overlap(citation, issue)),
		);
		for (const issue of sectionHits) {
			if (!hits.includes(issue.id)) hits.push(issue.id);
		}
		if (sectionHits.length > 0) truePositiveRecs += 1;
	}
	let unsupportedCitations = 0;
	const files = await projectFiles(options.cwd);
	for (const citation of citations) {
		if (!(await citationIsSupported(options.cwd, files, citation))) unsupportedCitations += 1;
	}
	unsupportedCitations += (report.match(/quote did not match the cited range/gu) ?? []).length;
	const usage = usageFrom(options.jsonl);
	const jevCostUsd = options.arm.jev ? jevCostFrom(report) : 0;
	return {
		fixture: options.fixture.name,
		split: options.fixture.split,
		arm: options.arm.id,
		repetition: options.repetition,
		ok: report !== "" || assistantText !== "",
		exitCode: options.exitCode,
		wallMs: options.wallMs,
		costUsd: usage.costUsd + jevCostUsd,
		jevCostUsd,
		inputTokens: usage.input,
		outputTokens: usage.output,
		recommendations: sections.length,
		citations,
		hits,
		truePositiveRecs,
		cleanFalsePositives: options.fixture.clean ? sections.length : 0,
		unsupportedCitations,
		report: (report === "" ? assistantText : report).slice(0, 20_000),
	};
}

async function runArm(
	fixture: Fixture,
	arm: Arm,
	repetition: number,
): Promise<RunResult> {
	const cwd = await fs.mkdtemp(path.join(os.tmpdir(), `genie-v2-${fixture.name}-${arm.id}-`));
	const started = Date.now();
	try {
		await fs.cp(path.join(root, "evals", "v2", "fixtures", fixture.name), cwd, { recursive: true });
		if (arm.jev) {
			await fs.mkdir(path.join(cwd, ".cache"), { recursive: true });
			await fs.writeFile(path.join(cwd, ".cache", "genie-consent"), "");
		}
		const env: NodeJS.ProcessEnv = { ...process.env };
		if (arm.jev) env.GENIE_EVAL_CONSENT = "1";
		else delete env.GENIE_EVAL_CONSENT;
		const { promise, resolve, reject } = Promise.withResolvers<{ code: number; jsonl: string; stderr: string }>();
		const child = spawn(
			process.env.OMP_BIN ?? "omp",
			[
				"--mode",
				"json",
				"-p",
				arm.prompt,
				"--no-session",
				"--auto-approve",
				"--tools",
				"read,grep,glob",
				"--max-cost",
				process.env.GENIE_V2_MAX_COST ?? "0.30",
				"--max-time",
				process.env.GENIE_V2_MAX_TIME ?? "300",
				"-e",
				extensionPath,
			],
			{ cwd, env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
		);
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new Error(`timed out after ${process.env.GENIE_V2_TIMEOUT_MS ?? "420000"}ms`));
		}, Number(process.env.GENIE_V2_TIMEOUT_MS ?? 420_000));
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
		return await scoreRun({
			fixture,
			arm,
			repetition,
			cwd,
			jsonl: result.jsonl,
			exitCode: result.code,
			wallMs: Date.now() - started,
		});
	} finally {
		await fs.rm(cwd, { recursive: true, force: true });
	}
}

function summarize(results: RunResult[], fixtures: Fixture[]): Record<string, unknown> {
	const arms = ["A", "B", "C"];
	const issueCounts = new Map(fixtures.map(fixture => [fixture.name, fixture.issueCount]));
	const byArm: Record<string, unknown> = {};
	for (const arm of arms) {
		const runs = results.filter(result => result.arm === arm);
		const seededRuns = runs.filter(result => (issueCounts.get(result.fixture) ?? 0) > 0);
		const totalHits = seededRuns.reduce((sum, result) => sum + result.hits.length, 0);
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
			recommendations: totalRecs,
			truePositiveRecs,
			precision: totalRecs === 0 ? 0 : truePositiveRecs / totalRecs,
			unsupportedCitations: unsupported,
			citations: totalCitations,
			unsupportedRate: totalCitations === 0 ? 0 : unsupported / totalCitations,
			cleanFalsePositives: cleanRuns.reduce((sum, result) => sum + result.cleanFalsePositives, 0),
			meanCostUsd: runs.length === 0 ? 0 : runs.reduce((sum, result) => sum + result.costUsd, 0) / runs.length,
			totalCostUsd: runs.reduce((sum, result) => sum + result.costUsd, 0),
			meanWallMs: runs.length === 0 ? 0 : runs.reduce((sum, result) => sum + result.wallMs, 0) / runs.length,
			inputTokens: runs.reduce((sum, result) => sum + result.inputTokens, 0),
			outputTokens: runs.reduce((sum, result) => sum + result.outputTokens, 0),
		};
	}
	return {
		generatedAt: new Date().toISOString(),
		model: "dolphin/deepseek-ai/DeepSeek-V4.1-Flash",
		runs: results.length,
		byArm,
		fixtures: fixtures.map(fixture => ({ name: fixture.name, split: fixture.split, issueCount: fixture.issueCount })),
		results: results.map(({ report: _report, ...rest }) => rest),
	};
}

async function main(): Promise<void> {
	if (process.env.GENIE_V2_EVAL !== "1") {
		console.log("Evaluation v2 is opt-in. Set GENIE_V2_EVAL=1 to run it.");
		return;
	}
	const allFixtures = await loadFixtures();
	const split = envValue("GENIE_V2_SPLIT");
	const fixtureFilter = envValue("GENIE_V2_FIXTURES")?.split(",").map(name => name.trim()).filter(Boolean);
	const armsFilter = envValue("GENIE_V2_ARMS")?.split(",").map(name => name.trim().toUpperCase());
	const repetitions = Number.parseInt(envValue("GENIE_V2_REPS") ?? "3", 10);
	const fixtures = allFixtures.filter(
		fixture =>
			(split === undefined || fixture.split === split) &&
			(fixtureFilter === undefined || fixtureFilter.includes(fixture.name)),
	);
	const arms = ARMS.filter(arm => armsFilter === undefined || armsFilter.includes(arm.id));
	const projected = fixtures.length * arms.length * repetitions * PER_RUN_ESTIMATE;
	console.log(`fixtures: ${fixtures.map(fixture => `${fixture.name}(${fixture.split})`).join(", ")}`);
	console.log(`arms: ${arms.map(arm => arm.id).join(", ")}; repetitions: ${repetitions}`);
	console.log(`projected spend: $${projected.toFixed(4)}; hard cap: $${CAP_USD.toFixed(2)}`);
	if (projected > CAP_USD) throw new Error(`projected spend $${projected.toFixed(2)} exceeds the $${CAP_USD} cap`);
	await fs.mkdir(runsDir, { recursive: true });
	const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
	const rawPath = path.join(runsDir, `v2-${stamp}.jsonl`);
	const summaryPath = path.join(runsDir, `v2-${stamp}-summary.json`);
	const results: RunResult[] = [];
	for (const fixture of fixtures) {
		for (const arm of arms) {
			for (let repetition = 1; repetition <= repetitions; repetition += 1) {
				const label = `${fixture.name} ${arm.id} rep ${repetition}`;
				try {
					const result = await runArm(fixture, arm, repetition);
					results.push(result);
					await fs.appendFile(rawPath, `${JSON.stringify(result)}\n`, "utf8");
					console.log(
						`${label}: ${result.ok ? "ok" : "no-report"} hits=${result.hits.length} recs=${result.recommendations} cost=$${result.costUsd.toFixed(6)} ${Math.round(result.wallMs / 1000)}s`,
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
						recommendations: 0,
						citations: [],
						hits: [],
						truePositiveRecs: 0,
						cleanFalsePositives: 0,
						unsupportedCitations: 0,
						report: "",
						error: error instanceof Error ? error.message : String(error),
					};
					results.push(result);
					await fs.appendFile(rawPath, `${JSON.stringify(result)}\n`, "utf8");
					console.log(`${label}: FAILED ${result.error ?? ""}`);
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
}

await main();
