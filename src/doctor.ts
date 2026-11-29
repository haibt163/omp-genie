import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import {
	describeJudgeFailure,
	endpointHost,
	isTestedJudgeVersion,
	judgeDestination,
	probeJudge,
	type JudgeProbe,
} from "./judge.ts";
import { sanitizeText } from "./sanitize.ts";
import { evalConsentGranted } from "./eval-consent.ts";

/** A fixed, harmless sentence so the doctor never sends project content. */
export const DOCTOR_STATE = "The quick brown fox jumps over the lazy dog.";

export const DOCTOR_QUESTIONS = {
	mentions_animal: {
		type: "noul" as const,
		instructions: "Does the state mention a non-human animal?",
		criteria: {
			true: "A fox, dog, or another animal is named.",
			false: "No animal is named.",
		},
	},
	sentence_kind: {
		type: "choice" as const,
		instructions: "What kind of sentence is the state?",
		criteria: {
			statement: "A declarative sentence.",
			question: "A question expecting an answer.",
			command: "An instruction or imperative.",
		},
	},
	tone: {
		type: "score" as const,
		instructions: "How neutral or emotive is the state?",
		criteria: ["Neutral", "Mildly expressive", "Strongly emotive"] as const,
	},
};

type DoctorQuestionId = keyof typeof DOCTOR_QUESTIONS;

export interface DoctorAnswerSummary {
	id: string;
	summary: string;
	probability?: number;
	probabilities?: Record<string, number>;
	confidence?: number;
}

export interface DoctorResult {
	report: string;
	sent: boolean;
	ok: boolean;
}

interface RawDoctorResult {
	api?: unknown;
	provider?: unknown;
	model?: unknown;
	answers?: unknown;
	usage?: unknown;
}

function credentialState(ctx: ExtensionContext, provider: string): string {
	try {
		const storage = ctx.modelRegistry.authStorage;
		const source = storage.keys.source(provider);
		if (source === undefined) return "absent";
		if (source.kind === "env") {
			return `present (environment: ${source.envVar ?? "declared variable"})`;
		}
		return `present (${source.kind})`;
	} catch {
		return "unknown (credential store unavailable)";
	}
}

function answerSummaries(answers: unknown): DoctorAnswerSummary[] {
	if (typeof answers !== "object" || answers === null) return [];
	const record = answers as Record<string, unknown>;
	const summaries: DoctorAnswerSummary[] = [];
	for (const id of Object.keys(DOCTOR_QUESTIONS) as DoctorQuestionId[]) {
		const answer = record[id];
		if (typeof answer !== "object" || answer === null) {
			summaries.push({ id, summary: "missing" });
			continue;
		}
		const value = answer as Record<string, unknown>;
		if (value.type === "noul" && typeof value.noul === "number") {
			summaries.push({ id, summary: `noul ${value.noul.toFixed(4)}`, probability: value.noul });
		} else if (
			value.type === "choice" &&
			typeof value.choice === "string" &&
			typeof value.probabilities === "object" &&
			value.probabilities !== null
		) {
			summaries.push({
				id,
				summary: `choice ${value.choice}`,
				probabilities: value.probabilities as Record<string, number>,
				...(typeof value.confidence === "number" ? { confidence: value.confidence } : {}),
			});
		} else if (
			value.type === "score" &&
			typeof value.score === "number" &&
			typeof value.probabilities === "object" &&
			value.probabilities !== null
		) {
			summaries.push({
				id,
				summary: `score ${value.score.toFixed(3)}`,
				probabilities: value.probabilities as Record<string, number>,
				...(typeof value.confidence === "number" ? { confidence: value.confidence } : {}),
			});
		} else {
			summaries.push({ id, summary: "unexpected shape" });
		}
	}
	return summaries;
}

function usageLine(raw: unknown): string {
	if (typeof raw !== "object" || raw === null) return "usage: not reported";
	const usage = raw as Record<string, unknown>;
	const input = typeof usage.input === "number" ? usage.input : 0;
	const output = typeof usage.output === "number" ? usage.output : 0;
	const cost =
		typeof usage.cost === "object" && usage.cost !== null && typeof (usage.cost as Record<string, unknown>).total === "number"
			? ((usage.cost as Record<string, unknown>).total as number)
			: undefined;
	return `usage: ${input} input, ${output} output${cost === undefined ? ", cost not reported" : `, $${cost.toFixed(6)}`}`;
}

function yesNo(value: boolean | undefined): string {
	return value === true ? "yes" : "no";
}

function capabilityLine(probe: JudgeProbe): string | undefined {
	if (probe.capability === undefined) return undefined;
	const c = probe.capability;
	return `import ${yesNo(c.imported)}, resolveJudge ${yesNo(c.resolveJudge)}, settings ${yesNo(c.settings)}, judge ${yesNo(c.judgeResolved)}, methods ${yesNo(c.methods)}, primary ${yesNo(c.primaryModel)}, shapes ${yesNo(c.adapterShapes)}`;
}

function fixSteps(probe: JudgeProbe, provider: string | undefined): string[] {
	const steps = [
		"1. In the shell that launches OMP, set the key for this session only:",
		"   `$env:TYPESAFE_API_KEY = \"<your TypeSafe key>\"` (PowerShell)",
		"   `export TYPESAFE_API_KEY=\"<your TypeSafe key>\"` (bash)",
		"   Do not put the key in a tracked file. Get it from https://console.typesafe.ai/keys.",
		"2. Or store it in OMP's encrypted credential store: `omp login typesafe`, then paste the key.",
		`3. Confirm the provider route: \`omp models ${provider ?? "typesafe"}\`.`,
		"4. Restart OMP and run `/genie doctor` again.",
	];
	if (probe.reason !== undefined) {
		steps.push("", `Last capability result: ${probe.reason}.`);
	}
	return steps;
}

function doctorConsent(probe: JudgeProbe): string {
	const destination = probe.primary === undefined ? "the configured judge route" : judgeDestination(probe.primary);
	return [
		"OMP Genie doctor will make one real judgment request.",
		"",
		`Destination: ${destination}`,
		`State: "${DOCTOR_STATE}"`,
		"Questions: one noul (animal mention), one choice (sentence kind), one score (tone).",
		"",
		"No project files, conversation, credentials, or user data are sent — only this fixed sentence.",
		"The result reports answer ids, probabilities, latency, and usage/cost.",
		"",
		"Proceed?",
	].join("\n");
}

async function callJudge(
	probe: JudgeProbe,
	signal: AbortSignal | undefined,
): Promise<{ raw: RawDoctorResult; kind: string; latencyMs: number }> {
	if (!probe.available || probe.judge === undefined) throw new Error("judge unavailable");
	const timeout = AbortSignal.timeout(30_000);
	const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
	const request = { state: DOCTOR_STATE, questions: DOCTOR_QUESTIONS };
	const started = performance.now();
	if (typeof probe.judge.withCandidate === "function") {
		const result = await probe.judge.withCandidate(async (candidateJudge, kind) => {
			const raw = (await candidateJudge.judge(request, { signal: combined })) as RawDoctorResult;
			return { raw, kind, latencyMs: performance.now() - started };
		}, { signal: combined });
		return result;
	}
	if (typeof probe.judge.judge === "function") {
		const raw = (await probe.judge.judge(request, { signal: combined })) as RawDoctorResult;
		return { raw, kind: "unknown", latencyMs: performance.now() - started };
	}
	throw new Error("judge API shape is incompatible");
}

export async function runDoctor(
	ctx: ExtensionContext,
	version: string,
	signal: AbortSignal | undefined,
): Promise<DoctorResult> {
	const interactive = ctx.mode === "tui" && ctx.hasUI;
	let probe: JudgeProbe;
	try {
		probe = await probeJudge(ctx, version);
	} catch {
		probe = { available: false, reason: "judge capability check failed" };
	}
	const tested = isTestedJudgeVersion(version);
	const lines: string[] = ["# OMP Genie doctor", ""];
	lines.push(`**OMP version:** ${sanitizeText(version).text}${tested ? " (tested)" : " (UNTESTED OMP VERSION)"}.`);
	if (probe.primary === undefined) {
		lines.push("**Judge route:** unavailable.", `**Reason:** ${sanitizeText(probe.reason ?? "unknown").text}.`);
	} else {
		const host = endpointHost(probe.primary.baseUrl) ?? "unknown host";
		lines.push(
			`**Judge route:** ${sanitizeText(probe.primary.provider).text}/${sanitizeText(probe.primary.id).text} (${sanitizeText(probe.primary.api).text} at ${host}).`,
			`**Credential:** ${credentialState(ctx, probe.primary.provider)}.`,
		);
	}
	const capability = capabilityLine(probe);
	if (capability !== undefined) lines.push(`**Capability checks:** ${capability}.`);
	if (!probe.available) {
		lines.push("", "**Result:** not sent. The judge capability check did not pass.", "", "**Fix steps:**", "", ...fixSteps(probe, probe.primary?.provider));
		return { report: `${lines.join("\n")}\n`, sent: false, ok: false };
	}
	const credential = probe.primary === undefined ? "absent" : credentialState(ctx, probe.primary.provider);
	if (probe.available && !interactive && !evalConsentGranted(ctx.cwd)) {
		lines.push(
			"",
			"**Result:** not sent. One real call requires the interactive TUI consent dialog.",
			"",
			"Run `/genie doctor` in the interactive TUI.",
		);
		if (!credential.startsWith("present")) {
			lines.push("", "**Fix steps:**", "", ...fixSteps(probe, probe.primary?.provider));
		}
		return { report: `${lines.join("\n")}\n`, sent: false, ok: false };
	}
	const evalConsent = evalConsentGranted(ctx.cwd);
	let approved = evalConsent;
	if (!evalConsent) {
		try {
			approved = await ctx.ui.confirm("OMP Genie doctor — send one test request", doctorConsent(probe));
		} catch {
			lines.push("", "**Result:** not sent. The consent dialog failed to open.");
			return { report: `${lines.join("\n")}\n`, sent: false, ok: false };
		}
	}
	if (!approved) {
		lines.push("", "**Result:** not sent. Consent was declined.");
		return { report: `${lines.join("\n")}\n`, sent: false, ok: false };
	}
	lines.push(
		"",
		evalConsent
			? "**Consent:** harness-only eval consent (`GENIE_EVAL_CONSENT=1` in a marked temporary fixture copy). The product's interactive consent dialog was not used for this run."
			: "**Consent:** approved for this one fixed request.",
		"",
	);
	try {
		const { raw, kind, latencyMs } = await callJudge(probe, signal);
		const api = typeof raw.api === "string" ? raw.api : "unknown";
		const provider = typeof raw.provider === "string" ? raw.provider : "unknown";
		const model = typeof raw.model === "string" ? raw.model : "unknown";
		const answers = answerSummaries(raw.answers);
		const missing = answers.filter(answer => answer.summary === "missing" || answer.summary === "unexpected shape");
		lines.push("## Result", "");
		lines.push(`**Answered by:** ${sanitizeText(api).text} / ${sanitizeText(provider).text} / ${sanitizeText(model).text} (${kind}).`);
		lines.push(`**Latency:** ${Math.round(latencyMs)} ms.`);
		lines.push(`**${usageLine(raw.usage)}**.`);
		lines.push("", "| Answer id | Result | Probability / distribution |", "| --- | --- | --- |");
		for (const answer of answers) {
			const distribution =
				answer.probabilities === undefined
					? answer.probability === undefined
						? ""
						: answer.probability.toFixed(4)
					: Object.entries(answer.probabilities)
							.map(([key, value]) => `${key}=${typeof value === "number" ? value.toFixed(4) : String(value)}`)
							.join(", ");
			lines.push(
				`| ${answer.id} | ${answer.summary} | ${distribution}${answer.confidence === undefined ? "" : ` (confidence ${answer.confidence.toFixed(4)})`} |`,
			);
		}
		lines.push("");
		if (missing.length > 0) {
			lines.push(`**Result:** FAILED validation — ${missing.map(answer => answer.id).join(", ")} missing or malformed.`, "", "**Fix steps:**", "", ...fixSteps(probe, probe.primary?.provider));
			return { report: `${lines.join("\n")}\n`, sent: true, ok: false };
		}
		lines.push("**Result:** VERIFIED. The configured judge route answered all three typed questions.");
		return { report: `${lines.join("\n")}\n`, sent: true, ok: true };
	} catch (error) {
		lines.push(
			"",
			`**Result:** FAILED — ${sanitizeText(describeJudgeFailure(error)).text}.`,
			"",
			"**Fix steps:**",
			"",
			...fixSteps(probe, probe.primary?.provider),
		);
		return { report: `${lines.join("\n")}\n`, sent: true, ok: false };
	}
}
