import type { EvidenceWindow } from "./context.ts";
import { isRecord } from "./guards.ts";
import { redactDeep } from "./sanitize.ts";
import type { JudgeProbe } from "./judge.ts";
import type { CandidateInput, GenieInput, JevObservationAnswers } from "./types.ts";

/** Observations per Jev request. Keeps each state small and each batch under the per-question context. */
export const JEV_CHUNK_OBSERVATIONS = 8;
export const JEV_TIMEOUT_MS = 30_000;
/** One Jev state plus questions must stay well under TypeSafe's 64 KiB request limit. */
export const JEV_STATE_LIMIT_BYTES = 32 * 1024;

export interface JevTriageResult {
	answers: Map<string, JevObservationAnswers>;
	clusters: string[][];
	api: string;
	provider: string;
	model: string;
	kind: "native" | "prompted" | "unknown";
	usage: { input: number; output: number; total: number; costUsd?: number };
	answerIds: string[];
	requests: number;
}

interface RawResult {
	api?: unknown;
	provider?: unknown;
	model?: unknown;
	answers?: unknown;
	usage?: unknown;
}

type JevBackend = Pick<JevTriageResult, "api" | "provider" | "model" | "kind">;

function chunk<T>(items: readonly T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
	return chunks;
}

function evidenceFor(candidate: CandidateInput): Record<string, unknown>[] {
	return candidate.evidence.map(item => {
		const redactedQuote = item.quote === undefined ? undefined : redactDeep(item.quote);
		const quoteRedacted = item.quote !== undefined && redactedQuote !== item.quote;
		return {
			kind: item.kind,
			...(item.path === undefined ? {} : { path: item.path }),
			...(item.startLine === undefined ? {} : { startLine: item.startLine }),
			...(item.endLine === undefined ? {} : { endLine: item.endLine }),
			...(item.quote === undefined ? {} : { quote: item.quote }),
			...(quoteRedacted ? { quote_redacted: true } : {}),
		};
	});
}

function observationFor(
	candidate: CandidateInput,
	window: readonly EvidenceWindow[] | undefined,
): Record<string, unknown> {
	return {
		id: candidate.id,
		title: candidate.title,
		lens: candidate.lens,
		claim: candidate.observed,
		whyItMatters: candidate.whyItMatters,
		evidence: evidenceFor(candidate),
		context: window ?? [],
	};
}

export function buildTriageState(
	input: GenieInput,
	observations: readonly CandidateInput[],
	windows?: ReadonlyMap<string, EvidenceWindow[]>,
): Record<string, unknown> {
	return redactDeep({
		projectGoals: input.projectGoals,
		focus: input.focus,
		assumptions: input.assumptions,
		observations: observations.map(observation => observationFor(observation, windows?.get(observation.id))),
	}) as Record<string, unknown>;
}

export function buildTriageQuestions(observations: readonly CandidateInput[]): Record<string, unknown> {
	const questions: Record<string, unknown> = {};
	for (const observation of observations) {
		const id = observation.id;
		questions[`${id}_real_defect`] = {
			type: "noul",
			instructions: `Observation ${id} ("${observation.title}"): Based only on the quoted evidence and its surrounding context, is the claimed defect or material risk actually present in this project, rather than a stylistic preference, a harmless observation, or a generic improvement?`,
			criteria: {
				true: "The evidence shows a real defect or material risk in this project.",
				false: "The evidence does not show a real defect; it is style, speculation, or generic advice.",
			},
		};
		questions[`${id}_specific`] = {
			type: "noul",
			instructions: `Observation ${id} ("${observation.title}"): Is this observation materially specific to this project's files, goals, or constraints, rather than a generic recommendation?`,
			criteria: {
				true: "It depends on this project's specific files, goals, or constraints.",
				false: "It would apply to almost any repository with little or no change.",
			},
		};
		questions[`${id}_supported`] = {
			type: "noul",
			instructions: `Observation ${id} ("${observation.title}"): Does the quoted evidence in the state directly support the stated claim without relying on assumptions?`,
			criteria: {
				true: "The quoted evidence directly supports the claim. A quote marked quote_redacted is a credential hidden for privacy; it can support a claim that a credential is hardcoded or exposed.",
				false: "The claim is unsupported, contradicted, or relies on assumptions.",
			},
		};
		questions[`${id}_generic`] = {
			type: "noul",
			instructions: `Observation ${id} ("${observation.title}"): Would this recommendation apply to almost any repository, rather than being materially specific to this project?`,
			criteria: {
				true: "It is generic advice that fits almost any repository.",
				false: "It is materially specific to this project.",
			},
		};
		questions[`${id}_actionable`] = {
			type: "noul",
			instructions: `Observation ${id} ("${observation.title}"): Can a maintainer verify and act on this observation within one focused work session using this repository?`,
			criteria: {
				true: "The next step is concrete and achievable in one session.",
				false: "It needs a large programme, unavailable systems, or an owner decision first.",
			},
		};
		questions[`${id}_severity`] = {
			type: "choice",
			instructions: `Observation ${id} ("${observation.title}"): If the claim is true, how severe is the consequence for this project's stated goals?`,
			criteria: {
				low: "Cosmetic or optional; little consequence if ignored.",
				medium: "A real but bounded quality or maintenance cost.",
				high: "A correctness, security, data, or release risk that should be fixed soon.",
				critical: "A severe, immediate risk to users, data, or the release.",
			},
		};
	}
	return questions;
}

export function buildDuplicateState(
	input: GenieInput,
	observations: readonly CandidateInput[],
): Record<string, unknown> {
	return redactDeep({
		projectGoals: input.projectGoals,
		observations: observations.map(observation => ({
			id: observation.id,
			title: observation.title,
			lens: observation.lens,
		})),
	}) as Record<string, unknown>;
}

function duplicateChoice(id: string): string {
	return `candidate_${id}`;
}

export function buildDuplicateQuestions(observations: readonly CandidateInput[]): Record<string, unknown> {
	const questions: Record<string, unknown> = {};
	observations.forEach((observation, index) => {
		if (index === 0) return;
		const earlier = observations.slice(0, index);
		const criteria: Record<string, string> = {
			none: "This observation makes a distinct point from every earlier observation.",
		};
		for (const candidate of earlier) criteria[duplicateChoice(candidate.id)] = `Same point as ${candidate.id}: ${candidate.title}`;
		questions[`${observation.id}_duplicate_of`] = {
			type: "choice",
			instructions: `Observation ${observation.id} ("${observation.title}"): Which earlier observation, if any, makes the same point?`,
			criteria,
		};
	});
	return questions;
}

function readProbability(answers: Record<string, unknown>, id: string): number {
	const answer = answers[id];
	if (!isRecord(answer) || answer.type !== "noul" || typeof answer.noul !== "number") {
		throw new Error(`incomplete_judgment: missing ${id}`);
	}
	if (!Number.isFinite(answer.noul) || answer.noul < 0 || answer.noul > 1) {
		throw new Error(`incomplete_judgment: invalid ${id}`);
	}
	return answer.noul;
}

const SEVERITY_WEIGHTS: Record<string, number> = {
	low: 0,
	medium: 0.33,
	high: 0.66,
	critical: 1,
};

function readSeverity(answers: Record<string, unknown>, id: string): { severity: number; choice: string } {
	const answer = answers[id];
	if (
		!isRecord(answer) ||
		answer.type !== "choice" ||
		typeof answer.choice !== "string" ||
		!isRecord(answer.probabilities)
	) {
		throw new Error(`incomplete_judgment: invalid ${id}`);
	}
	const choice = answer.choice;
	if (!Object.hasOwn(SEVERITY_WEIGHTS, choice) || !Object.hasOwn(answer.probabilities, choice)) {
		throw new Error(`incomplete_judgment: invalid choice for ${id}`);
	}
	let expected = 0;
	for (const [label, probability] of Object.entries(answer.probabilities)) {
		if (!Object.hasOwn(SEVERITY_WEIGHTS, label) || typeof probability !== "number" ||
			!Number.isFinite(probability) || probability < 0 || probability > 1) {
			throw new Error(`incomplete_judgment: invalid probability for ${id}`);
		}
		expected += (SEVERITY_WEIGHTS[label] ?? 0) * probability;
	}
	if (expected > 1 + Number.EPSILON) throw new Error(`incomplete_judgment: invalid weighted severity for ${id}`);
	return { severity: Math.min(expected, 1), choice };
}

function readUsage(raw: unknown): { input: number; output: number; total: number; costUsd?: number } | undefined {
	if (!isRecord(raw)) return undefined;
	const input = typeof raw.input === "number" && Number.isFinite(raw.input) ? raw.input : 0;
	const output = typeof raw.output === "number" && Number.isFinite(raw.output) ? raw.output : 0;
	const total =
		typeof raw.totalTokens === "number" && Number.isFinite(raw.totalTokens) ? raw.totalTokens : input + output;
	const cost =
		isRecord(raw.cost) && typeof raw.cost.total === "number" && Number.isFinite(raw.cost.total)
			? raw.cost.total
			: undefined;
	return { input, output, total, ...(cost === undefined ? {} : { costUsd: cost }) };
}

function addUsage(
	left: JevTriageResult["usage"] | undefined,
	right: JevTriageResult["usage"] | undefined,
): JevTriageResult["usage"] {
	if (left === undefined) return right ?? { input: 0, output: 0, total: 0 };
	if (right === undefined) return left;
	return {
		input: left.input + right.input,
		output: left.output + right.output,
		total: left.total + right.total,
		...(left.costUsd === undefined && right.costUsd === undefined
			? {}
			: { costUsd: (left.costUsd ?? 0) + (right.costUsd ?? 0) }),
	};
}

export function prepareJevState(state: Record<string, unknown>): { state: Record<string, unknown>; bytes: number } {
	const sanitized = redactDeep(state);
	return { state: sanitized, bytes: Buffer.byteLength(JSON.stringify(sanitized), "utf8") };
}

async function oneCall(
	probe: JudgeProbe,
	state: Record<string, unknown>,
	questions: Record<string, unknown>,
	signal: AbortSignal | undefined,
): Promise<{ raw: RawResult; kind: string }> {
	if (!probe.available || probe.judge === undefined) throw new Error("judge unavailable");
	const timeout = AbortSignal.timeout(JEV_TIMEOUT_MS);
	const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
	combined.throwIfAborted();
	const prepared = prepareJevState(state);
	if (prepared.bytes > JEV_STATE_LIMIT_BYTES) {
		throw new Error(`state_too_large: one sanitised Jev state is ${prepared.bytes} bytes; the limit is ${JEV_STATE_LIMIT_BYTES}`);
	}
	const request = { state: prepared.state, questions: redactDeep(questions) };
	if (typeof probe.judge.withCandidate === "function") {
		return probe.judge.withCandidate(async (candidateJudge, kind) => {
			combined.throwIfAborted();
			const raw = await candidateJudge.judge(request, { signal: combined });
			return { raw, kind };
		}, { signal: combined });
	}
	if (typeof probe.judge.judge === "function") {
		const raw = await probe.judge.judge(request, { signal: combined });
		return { raw, kind: "unknown" };
	}
	throw new Error("judge API shape is incompatible");
}

function attribution(raw: RawResult, callKind: string): JevBackend {
	const api = typeof raw.api === "string" ? raw.api.trim() : "";
	const provider = typeof raw.provider === "string" ? raw.provider.trim() : "";
	const model = typeof raw.model === "string" ? raw.model.trim() : "";
	if (api === "" || provider === "" || model === "") throw new Error("unattributed_judgment");
	const kind = callKind === "native" ? "native" : callKind === "text" || callKind === "local" ? "prompted" : "unknown";
	return { api, provider, model, kind };
}

function unionFind(ids: readonly string[]): {
	union: (left: string, right: string) => void;
	clusters: () => string[][];
} {
	const parent = new Map(ids.map(id => [id, id]));
	const find = (id: string): string => {
		let root = parent.get(id) ?? id;
		while (root !== (parent.get(root) ?? root)) root = parent.get(root) ?? root;
		parent.set(id, root);
		return root;
	};
	const union = (left: string, right: string): void => {
		const a = find(left);
		const b = find(right);
		if (a !== b) parent.set(b, a);
	};
	const clusters = (): string[][] => {
		const groups = new Map<string, string[]>();
		for (const id of ids) {
			const root = find(id);
			const group = groups.get(root) ?? [];
			group.push(id);
			groups.set(root, group);
		}
		return [...groups.values()].filter(group => group.length > 1);
	};
	return { union, clusters };
}

function duplicateLinks(
	answers: Record<string, unknown>,
	observations: readonly CandidateInput[],
): Array<[string, string]> {
	const links: Array<[string, string]> = [];
	for (let index = 1; index < observations.length; index += 1) {
		const observation = observations[index];
		if (observation === undefined) continue;
		const id = `${observation.id}_duplicate_of`;
		const answer = answers[id];
		if (!isRecord(answer) || answer.type !== "choice" || typeof answer.choice !== "string" || !isRecord(answer.probabilities)) {
			throw new Error(`incomplete_judgment: invalid ${id}`);
		}
		const choice = answer.choice;
		const probability = answer.probabilities[choice];
		if (typeof probability !== "number" || !Number.isFinite(probability) || probability < 0 || probability > 1) {
			throw new Error(`incomplete_judgment: invalid probability for ${id}`);
		}
		if (choice === "none") continue;
		const original = observations.slice(0, index).find(candidate => duplicateChoice(candidate.id) === choice);
		if (original === undefined) {
			throw new Error(`incomplete_judgment: invalid choice for ${id}`);
		}
		if (probability >= 0.6) links.push([original.id, observation.id]);
	}
	return links;
}

export function probeJevShapes(): boolean {
	const candidate: CandidateInput = {
		id: "shape_probe",
		title: "Shape probe",
		lens: "correctness",
		observed: "Probe.",
		evidence: [],
		whyItMatters: "Probe.",
		verifyOrDo: "Probe.",
		nextPrompt: "Probe.",
		impact: 1,
		alignment: 1,
		feasibility: 1,
		confidence: 0,
		evidenceStatus: "UNVERIFIED",
		genericRisk: 0,
		whatWouldChangeRanking: "Probe.",
	};
	try {
		const questions = buildTriageQuestions([candidate]);
		const answers: Record<string, unknown> = {};
		for (const id of Object.keys(questions)) {
			if (id.endsWith("_severity")) {
				answers[id] = {
					type: "choice",
					choice: "medium",
					probabilities: { low: 0.1, medium: 0.6, high: 0.2, critical: 0.1 },
					confidence: 0.6,
				};
			} else {
				answers[id] = { type: "noul", noul: 0.5 };
			}
		}
		readProbability(answers, "shape_probe_real_defect");
		readProbability(answers, "shape_probe_specific");
		readProbability(answers, "shape_probe_supported");
		readProbability(answers, "shape_probe_generic");
		readProbability(answers, "shape_probe_actionable");
		readSeverity(answers, "shape_probe_severity");
		return true;
	} catch {
		return false;
	}
}

/**
 * Triage all observations with Jev: specificity, quote support, generic risk,
 * actionability, and severity in batches; then one duplicate-clustering pass.
 * Throws on any incomplete or unattributed result so the caller can degrade
 * honestly instead of ranking partial data.
 */
export async function runJevTriage(
	probe: JudgeProbe,
	input: GenieInput,
	signal: AbortSignal | undefined,
	windows?: ReadonlyMap<string, EvidenceWindow[]>,
): Promise<JevTriageResult> {
	const observations = input.candidates;
	const answers = new Map<string, JevObservationAnswers>();
	let usage: JevTriageResult["usage"] | undefined;
	let backend: JevBackend | undefined;
	let requests = 0;
	const answerIds: string[] = [];
	const recordCall = (raw: RawResult, callKind: string): void => {
		signal?.throwIfAborted();
		const current = attribution(raw, callKind);
		if (backend !== undefined && (
			backend.provider !== current.provider || backend.model !== current.model ||
			backend.api !== current.api || backend.kind !== current.kind
		)) {
			throw new Error("mixed_judgment_attribution: Jev requests returned different backends or route kinds");
		}
		backend = current;
		requests += 1;
		usage = addUsage(usage, readUsage(raw.usage));
	};

	for (const batch of chunk(observations, JEV_CHUNK_OBSERVATIONS)) {
		const state = buildTriageState(input, batch, windows);
		const { raw, kind: callKind } = await oneCall(
			probe,
			state,
			buildTriageQuestions(batch),
			signal,
		);
		recordCall(raw, callKind);
		if (!isRecord(raw.answers)) throw new Error("incomplete_judgment");
		for (const observation of batch) {
			const answersFor = raw.answers;
			const realDefect = readProbability(answersFor, `${observation.id}_real_defect`);
			const specific = readProbability(answersFor, `${observation.id}_specific`);
			const support = readProbability(answersFor, `${observation.id}_supported`);
			const generic = readProbability(answersFor, `${observation.id}_generic`);
			const actionable = readProbability(answersFor, `${observation.id}_actionable`);
			const severity = readSeverity(answersFor, `${observation.id}_severity`);
			answers.set(observation.id, {
				realDefect,
				specific,
				support,
				generic,
				actionable,
				severity: severity.severity,
				severityChoice: severity.choice,
			});
			answerIds.push(
				`${observation.id}_real_defect`,
				`${observation.id}_specific`,
				`${observation.id}_supported`,
				`${observation.id}_generic`,
				`${observation.id}_actionable`,
				`${observation.id}_severity`,
			);
		}
	}

	const sets = unionFind(observations.map(observation => observation.id));
	if (observations.length > 1) {
		const questions = buildDuplicateQuestions(observations);
		const { raw, kind } = await oneCall(probe, buildDuplicateState(input, observations), questions, signal);
		recordCall(raw, kind);
		if (!isRecord(raw.answers)) throw new Error("incomplete_judgment");
		for (const [left, right] of duplicateLinks(raw.answers, observations)) sets.union(left, right);
		answerIds.push(...Object.keys(questions));
	}
	return {
		answers,
		clusters: sets.clusters(),
		...(backend ?? { api: "", provider: "", model: "", kind: "unknown" }),
		usage: usage ?? { input: 0, output: 0, total: 0 },
		answerIds,
		requests,
	};
}
