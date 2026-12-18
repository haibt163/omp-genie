import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { buildEvidenceWindows } from "./context.ts";
import { isDeniedRelativePath, verifyAllEvidence } from "./evidence.ts";
import {
	FALLBACK_SOURCE,
	judgeDestination,
	judgeIndependenceFailure,
	probeJudge as defaultProbeJudge,
	type JudgeModelInfo,
	type JudgeProbe,
} from "./judge.ts";
import { buildDuplicateState, buildTriageState, JEV_CHUNK_OBSERVATIONS, JEV_STATE_LIMIT_BYTES, prepareJevState, runJevTriage, type JevTriageResult } from "./jev.ts";
import { evalConsentGranted } from "./eval-consent.ts";
import { formatReport, storedReport } from "./report.ts";
import {
	applyJevGate,
	clearsJevGate,
	dropDuplicateEvaluations,
	evaluateCandidate,
	JEV_GATE,
	sortEvaluations,
} from "./scoring.ts";
import type { CandidateEvaluation, GenieInput, JudgeOutcome, RankingResult } from "./types.ts";
import { parseGenieInput } from "./validate.ts";
import { sanitizeText } from "./sanitize.ts";

/** One Jev chunk state plus questions must stay well under TypeSafe's 64 KiB request limit. */
export const MAX_JEV_STATE_BYTES = JEV_STATE_LIMIT_BYTES;

export interface RankOptions {
	version: string;
	probeJudge?: (ctx: ExtensionContext, version: string) => Promise<JudgeProbe>;
}

function validationFailure(errors: string[]): RankingResult {
	const text = [
		"OMP Genie could not validate the input. Correct these fields and call `genie_rank` once more:",
		"",
		...errors.map(error => `- ${error}`),
	].join("\n");
	return {
		ok: false,
		report: text,
		details: { errors },
	};
}

function degraded(reason: string): JudgeOutcome {
	return { status: "degraded", route: "reduced", reason };
}

function cancelledRanking(): RankingResult {
	return { ok: false, report: "OMP Genie ranking was cancelled.", details: { error: "cancelled" } };
}

function sameJudgeRoute(left: JudgeModelInfo, right: JudgeModelInfo): boolean {
	return (
		left.provider === right.provider &&
		left.id === right.id &&
		left.api === right.api &&
		left.baseUrl === right.baseUrl
	);
}

function consentMessage(input: GenieInput, probe: JudgeProbe, requests: number): string {
	const destination = probe.primary === undefined ? "unknown" : judgeDestination(probe.primary);
	const lines = [
		"OMP Genie will send sanitised project observations to TypeSafe Jev through OMP's configured judge route.",
		"",
	];
	if (probe.untestedVersion === true) {
		lines.push(
			`**${probe.versionWarning ?? "UNTESTED OMP VERSION"}**`,
			"All capability checks passed, but this route has not been exercised on this OMP version.",
			"",
		);
	}
	lines.push(`Primary destination: ${destination}`);
	const fallbacks = (probe.fallbacks ?? []).filter(
		candidate => probe.primary === undefined || !sameJudgeRoute(candidate, probe.primary),
	);
	if (fallbacks.length > 0) {
		lines.push("", "Configured candidates OMP may try next:");
		for (const candidate of fallbacks.slice(0, 5)) lines.push(`- ${judgeDestination(candidate)}`);
		if (fallbacks.length > 5) lines.push(`- and ${fallbacks.length - 5} more configured candidate(s)`);
		lines.push("Another provider may answer if an earlier candidate fails.");
	} else {
		lines.push("", `Fallback route: ${probe.fallbackSource ?? FALLBACK_SOURCE}.`, "Another provider may answer.");
	}
	lines.push(
		"",
		`${input.candidates.length} observations, ${requests} Genie judge call${requests === 1 ? "" : "s"} including any duplicate check. OMP may split or retry provider requests.`,
		"Payload: project goals, focus, assumptions, titles, claims, why they matter, paths, line ranges, redacted quotes, and short surrounding source context. Each Genie call caps its evidence state at 32 KiB.",
		"No conversation, full files, images, system prompts, or exact next prompts are sent.",
		"Redaction is best-effort; secrets may remain. TypeSafe documents that it does not train on customer requests.",
		"",
		"Proceed?",
	);
	return lines.join("\n");
}

function detailsFor(
	input: GenieInput,
	allEvaluations: CandidateEvaluation[],
	evaluations: CandidateEvaluation[],
	outcome: JudgeOutcome,
	interactive: boolean,
): Record<string, unknown> {
	return {
		focus: input.focus,
		interactive,
		observationCount: input.candidates.length,
		rankedCount: evaluations.length,
		gate: outcome.gate,
		evaluations: allEvaluations.map(evaluation => ({
			id: evaluation.candidate.id,
			title: sanitizeText(evaluation.candidate.title).text,
			classification: evaluation.classification,
			evidenceStatus: evaluation.finalEvidenceStatus,
			score: evaluation.score.total,
			evidenceStrength: evaluation.evidenceStrength,
			genericCapApplied: evaluation.genericCapApplied,
			clearedGate: clearsJevGate(evaluation.jev),
			...(evaluation.duplicateOf === undefined ? {} : { duplicateOf: evaluation.duplicateOf }),
			...(evaluation.jev === undefined
				? {}
				: {
						jev: {
							realDefect: evaluation.jev.realDefect,
							specific: evaluation.jev.specific,
							support: evaluation.jev.support,
							generic: evaluation.jev.generic,
							actionable: evaluation.jev.actionable,
							severity: evaluation.jev.severity,
							severityChoice: evaluation.jev.severityChoice,
						},
					}),
			citations: evaluation.candidate.evidence
				.filter(
					item =>
						item.kind === "file" &&
						item.path !== undefined &&
						item.startLine !== undefined &&
						item.endLine !== undefined,
				)
				.map(item => ({ path: item.path, startLine: item.startLine, endLine: item.endLine })),
		})),
		recommendations: evaluations.slice(0, 3).map(evaluation => ({
			title: sanitizeText(evaluation.candidate.title).text,
			classification: evaluation.classification,
			evidenceStatus: evaluation.finalEvidenceStatus,
			score: evaluation.score.total,
			evidenceStrength: evaluation.evidenceStrength,
			genericCapApplied: evaluation.genericCapApplied,
			nextPrompt: sanitizeText(evaluation.nextPrompt).text,
			...(evaluation.jev === undefined
				? {}
				: {
						jev: {
							realDefect: evaluation.jev.realDefect,
							specific: evaluation.jev.specific,
							support: evaluation.jev.support,
							generic: evaluation.jev.generic,
							actionable: evaluation.jev.actionable,
							severity: evaluation.jev.severity,
							severityChoice: evaluation.jev.severityChoice,
						},
					}),
			...(evaluation.duplicates === undefined ? {} : { duplicates: evaluation.duplicates }),
		})),
		judge: {
			status: outcome.status,
			...(outcome.route === undefined ? {} : { route: outcome.route }),
			...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
			...(outcome.api === undefined ? {} : { api: outcome.api }),
			...(outcome.provider === undefined ? {} : { provider: outcome.provider }),
			...(outcome.model === undefined ? {} : { model: outcome.model }),
			...(outcome.kind === undefined ? {} : { kind: outcome.kind }),
			...(outcome.usage === undefined ? {} : { usage: outcome.usage }),
			...(outcome.answerIds === undefined ? {} : { answerIds: outcome.answerIds }),
			...(outcome.validation === undefined ? {} : { validation: outcome.validation }),
			...(outcome.requests === undefined ? {} : { requests: outcome.requests }),
			...(outcome.duplicateClusters === undefined ? {} : { duplicateClusters: outcome.duplicateClusters }),
			...(outcome.untestedVersion === undefined ? {} : { untestedVersion: outcome.untestedVersion }),
			...(outcome.versionWarning === undefined ? {} : { versionWarning: outcome.versionWarning }),
		},
	};
}

function outcomeFromTriage(triage: JevTriageResult, probe: JudgeProbe, evalConsent: boolean): JudgeOutcome {
	return {
		status: "judged",
		route: "jev",
		api: triage.api,
		provider: triage.provider,
		model: triage.model,
		kind: triage.kind,
		usage: triage.usage,
		byObservation: triage.answers,
		duplicateClusters: triage.clusters,
		answerIds: triage.answerIds,
		validation: "all_answer_ids_present",
		requests: triage.requests,
		...(evalConsent ? { evalConsent: true } : {}),
		...(probe.untestedVersion === true
			? {
					untestedVersion: true,
					...(probe.versionWarning === undefined ? {} : { versionWarning: probe.versionWarning }),
				}
			: {}),
	};
}

export async function rankCandidates(
	raw: unknown,
	ctx: ExtensionContext,
	signal: AbortSignal | undefined,
	options: RankOptions,
): Promise<RankingResult> {
	const isCancelled = () => signal?.aborted === true;
	if (isCancelled()) return cancelledRanking();
	if (ctx.agent.kind !== "main") {
		return {
			ok: false,
			report: "OMP Genie runs only in the main session, not in a subagent.",
			details: { error: "subagent" },
		};
	}
	const parsed = parseGenieInput(raw);
	if (!parsed.ok) return validationFailure(parsed.errors);
	const input = parsed.value;
	const interactive = ctx.mode === "tui" && ctx.hasUI;
	const evalConsent = evalConsentGranted(ctx.cwd);

	let summaries;
	try {
		summaries = await verifyAllEvidence(input.candidates, ctx.cwd);
	} catch {
		if (isCancelled()) return cancelledRanking();
		return {
			ok: false,
			report: "OMP Genie could not check citations against the project. No report was produced.",
			details: { error: "citation_check_failed" },
		};
	}
	if (isCancelled()) return cancelledRanking();

	let outcome = degraded(
		interactive
			? "TypeSafe Jev is not available; reduced ranking uses checked evidence and the main model only."
			: "interactive consent is unavailable in this host mode; nothing was sent to TypeSafe",
	);

	if (input.candidates.length > 0 && (interactive || evalConsent) && ctx.model === undefined) {
		outcome = degraded("the active model is unavailable; independence could not be established; nothing was sent to TypeSafe");
	} else if (input.candidates.length > 0 && (interactive || evalConsent)) {
		let probe: JudgeProbe;
		try {
			probe = await (options.probeJudge ?? defaultProbeJudge)(ctx, options.version);
		} catch {
			probe = { available: false, reason: "judge capability check failed" };
		}
		if (isCancelled()) return cancelledRanking();
		if (!probe.available) {
			outcome = degraded(
				`${probe.reason ?? "TypeSafe Jev is unavailable"}; reduced ranking uses checked evidence and the main model only`,
			);
		} else {
			const windows = await buildEvidenceWindows(ctx.cwd, input.candidates, summaries);
			if (isCancelled()) return cancelledRanking();
			const judgeInput = {
				...input,
				candidates: input.candidates.map((candidate, index) => ({
					...candidate,
					evidence: candidate.evidence.filter((item, itemIndex) => {
						const check = summaries[index]?.checks[itemIndex]?.check;
						return check !== "excluded" && check !== "outside_project" &&
							(item.path === undefined || !isDeniedRelativePath(item.path));
					}),
				})),
			};
			const candidateCount = input.candidates.length;
			let maxStateBytes = 0;
			for (let offset = 0; offset < candidateCount; offset += JEV_CHUNK_OBSERVATIONS) {
				const batch = judgeInput.candidates.slice(offset, offset + JEV_CHUNK_OBSERVATIONS);
				const state = buildTriageState(judgeInput, batch, windows);
				maxStateBytes = Math.max(maxStateBytes, prepareJevState(state).bytes);
			}
			if (candidateCount > 1) {
				const state = buildDuplicateState(judgeInput, judgeInput.candidates);
				maxStateBytes = Math.max(maxStateBytes, prepareJevState(state).bytes);
			}
			if (maxStateBytes > MAX_JEV_STATE_BYTES) {
				return validationFailure([
					`one sanitised Jev batch is ${maxStateBytes} bytes; the limit is ${MAX_JEV_STATE_BYTES}. Shorten titles/claims/whyItMatters, use fewer/shorter evidence quotes, or reduce the context window.`,
				]);
			}
			const requests = Math.ceil(candidateCount / JEV_CHUNK_OBSERVATIONS) + (candidateCount > 1 ? 1 : 0);
			let approved = evalConsent;
			let consentError = false;
			if (!evalConsent) {
				try {
					approved = await ctx.ui.confirm(
						"OMP Genie — TypeSafe Jev triage consent",
						consentMessage(judgeInput, probe, requests),
						{ signal },
					);
				} catch {
					consentError = true;
				}
			}
			if (isCancelled()) return cancelledRanking();
			if (approved) {
				try {
					const triage = await runJevTriage(probe, judgeInput, signal, windows);
					const independenceFailure = judgeIndependenceFailure(ctx, probe, triage);
					outcome = independenceFailure === undefined
						? outcomeFromTriage(triage, probe, evalConsent)
						: degraded(independenceFailure);
				} catch (error) {
					outcome = degraded(
						`TypeSafe Jev triage failed (${sanitizeText(error instanceof Error ? error.message : String(error)).text}); reduced ranking used`,
					);
				}
			} else {
				outcome = degraded(
					consentError
						? "the consent dialog failed; nothing was sent to TypeSafe"
						: "consent declined; nothing was sent to TypeSafe",
				);
			}
		}
	}
	if (isCancelled()) return cancelledRanking();

	const evaluations = sortEvaluations(
		input.candidates.map((candidate, index) => {
			const jev = outcome.status === "judged" ? outcome.byObservation?.get(candidate.id) : undefined;
			return evaluateCandidate(
				candidate,
				summaries[index] ?? { quoteCount: 0, rangeCount: 0, failedCount: 0, checks: [] },
				jev,
			);
		}),
	);
	if (outcome.status === "judged") {
		const clusterOf = new Map<string, string>();
		for (const cluster of outcome.duplicateClusters ?? []) {
			const first = cluster[0];
			if (first === undefined) continue;
			for (const id of cluster.slice(1)) clusterOf.set(id, first);
		}
		for (const evaluation of evaluations) {
			const duplicateOf = clusterOf.get(evaluation.candidate.id);
			if (duplicateOf !== undefined) evaluation.duplicateOf = duplicateOf;
		}
	}
	const deduped = outcome.status === "judged" ? dropDuplicateEvaluations(evaluations) : evaluations;
	const gated = outcome.status === "judged" ? applyJevGate(deduped) : { kept: deduped, rejected: [] };
	if (outcome.status === "judged") {
		outcome.gate = {
			thresholds: JEV_GATE,
			cleared: gated.kept.length,
			rejected: gated.rejected.length,
			abstained: gated.kept.length === 0,
		};
	}
	const ranked = gated.kept;
	const report = formatReport(
		input,
		ranked,
		outcome,
		interactive,
		options.version,
		ctx.model === undefined ? undefined : { provider: ctx.model.provider, id: ctx.model.id },
	);
	return {
		ok: true,
		report,
		stored: storedReport(input, ranked),
		details: detailsFor(input, evaluations, ranked, outcome, interactive),
	};
}
