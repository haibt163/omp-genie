import type {
	CandidateEvaluation,
	CandidateInput,
	Classification,
	EvidenceSummary,
	FinalEvidenceStatus,
	JevGateThresholds,
	JevObservationAnswers,
	ScoreBreakdown,
} from "./types.ts";

/**
 * Probabilities and normalized local evidence feed most of the score. The main
 * model keeps a reduced 20-point share. These weights are provisional, tuned on
 * the development fixtures only, and are a heuristic — not calibrated risk.
 */
export const JEV_WEIGHTS = {
	specificity: 15,
	support: 15,
	actionable: 10,
	severity: 15,
	evidence: 25,
	mainModel: 20,
} as const;

/** Reduced mode: no Jev call was made, so rank on checked evidence and the main model. */
export const REDUCED_WEIGHTS = {
	evidence: 40,
	mainModel: 60,
} as const;

export const GENERIC_PROBABILITY_CAP = 0.65;
export const GENERIC_SELF_RISK_CAP = 0.7;
export const GENERIC_SCORE_CAP = 40;
export const OWNER_DECISION_MIN_SCORE = 50;
export const MUST_FIX_MIN_SCORE = 70;
export const MUST_FIX_MIN_IMPACT = 4;
export const MUST_FIX_MIN_JEV_SEVERITY = 0.6;
export const JEV_SUPPORT_CONFLICT_MAX = 0.35;
export const JEV_SUPPORT_WEAK_MAX = 0.5;
export const DUPLICATE_CHOICE_MIN_PROBABILITY = 0.6;

/**
 * Calibrated-abstention bar. A Jev-ranked observation is shown only if it
 * clears every threshold. These values are provisional, tuned on the seeded
 * development fixtures only, and are not calibrated risk.
 */
export const JEV_GATE: JevGateThresholds = {
	minRealDefect: 0.55,
	minSupport: 0.5,
	minSpecific: 0.5,
	maxGeneric: 0.45,
	minActionable: 0.5,
};

export interface JevGateResult {
	kept: CandidateEvaluation[];
	rejected: CandidateEvaluation[];
}

export function clearsJevGate(
	jev: JevObservationAnswers | undefined,
	thresholds: JevGateThresholds = JEV_GATE,
): boolean {
	if (jev === undefined) return true;
	return (
		jev.realDefect >= thresholds.minRealDefect &&
		jev.support >= thresholds.minSupport &&
		jev.specific >= thresholds.minSpecific &&
		jev.generic <= thresholds.maxGeneric &&
		jev.actionable >= thresholds.minActionable
	);
}

/** Filter already-ranked evaluations. Reduced mode has no probabilities, so it is not gated. */
export function applyJevGate(
	evaluations: CandidateEvaluation[],
	thresholds: JevGateThresholds = JEV_GATE,
): JevGateResult {
	const kept: CandidateEvaluation[] = [];
	const rejected: CandidateEvaluation[] = [];
	for (const evaluation of evaluations) {
		if (clearsJevGate(evaluation.jev, thresholds)) kept.push(evaluation);
		else rejected.push(evaluation);
	}
	return { kept, rejected };
}

export function evidenceStrength(summary: EvidenceSummary): number {
	if (summary.quoteCount >= 3) return 5;
	if (summary.quoteCount === 2) return 4;
	if (summary.quoteCount === 1) return 3;
	if (summary.rangeCount >= 2) return 3;
	if (summary.rangeCount === 1) return 2;
	return 1;
}

export function finalEvidenceStatus(
	claimed: CandidateInput["evidenceStatus"],
	summary: EvidenceSummary,
	jevSupport: number | undefined,
): FinalEvidenceStatus {
	if (summary.failedCount > 0) return "CONFLICTING / INSUFFICIENT";
	if (jevSupport !== undefined && jevSupport <= JEV_SUPPORT_CONFLICT_MAX) {
		return "CONFLICTING / INSUFFICIENT";
	}
	if (claimed === "CONFLICTING_INSUFFICIENT") return "CONFLICTING / INSUFFICIENT";
	if (claimed === "UNVERIFIED") return "UNVERIFIED";
	if (jevSupport !== undefined && jevSupport < JEV_SUPPORT_WEAK_MAX) return "UNVERIFIED";
	if (summary.quoteCount + summary.rangeCount === 0) return "UNVERIFIED";
	return "VERIFIED";
}

function mainModelScore(candidate: CandidateInput, weight: number): number {
	const average = (candidate.impact + candidate.alignment + candidate.feasibility) / 3;
	return ((average - 1) / 4) * weight;
}

export function computeScore(
	candidate: CandidateInput,
	strength: number,
	jev: JevObservationAnswers | undefined,
): ScoreBreakdown {
	const evidenceNorm = (strength - 1) / 4;
	if (jev === undefined) {
		const evidence = evidenceNorm * REDUCED_WEIGHTS.evidence;
		const mainModel = mainModelScore(candidate, REDUCED_WEIGHTS.mainModel);
		return { evidence, mainModel, total: Math.round(evidence + mainModel) };
	}
	const jevSpecificity = jev.specific * JEV_WEIGHTS.specificity;
	const jevSupport = jev.support * JEV_WEIGHTS.support;
	const jevActionable = jev.actionable * JEV_WEIGHTS.actionable;
	const jevSeverity = jev.severity * JEV_WEIGHTS.severity;
	const evidence = evidenceNorm * JEV_WEIGHTS.evidence;
	const mainModel = mainModelScore(candidate, JEV_WEIGHTS.mainModel);
	return {
		jevSpecificity,
		jevSupport,
		jevActionable,
		jevSeverity,
		evidence,
		mainModel,
		total: Math.round(jevSpecificity + jevSupport + jevActionable + jevSeverity + evidence + mainModel),
	};
}

export function applyGenericCap(
	score: number,
	jev: JevObservationAnswers | undefined,
	selfRisk: number,
): { total: number; applied: boolean; basis?: "independent" | "self_assessment" } {
	if (jev !== undefined) {
		if (jev.generic >= GENERIC_PROBABILITY_CAP) {
			return { total: Math.min(score, GENERIC_SCORE_CAP), applied: score > GENERIC_SCORE_CAP, basis: "independent" };
		}
		return { total: score, applied: false };
	}
	if (selfRisk >= GENERIC_SELF_RISK_CAP) {
		return { total: Math.min(score, GENERIC_SCORE_CAP), applied: score > GENERIC_SCORE_CAP, basis: "self_assessment" };
	}
	return { total: score, applied: false };
}

export function classify(
	candidate: CandidateInput,
	score: number,
	jev: JevObservationAnswers | undefined,
): Classification {
	if (candidate.ownerDecision !== undefined && score >= OWNER_DECISION_MIN_SCORE) {
		return "OWNER DECISION REQUIRED";
	}
	const severeEnough = jev === undefined ? candidate.impact >= MUST_FIX_MIN_IMPACT : jev.severity >= MUST_FIX_MIN_JEV_SEVERITY;
	if (score >= MUST_FIX_MIN_SCORE && severeEnough) return "MUST FIX / VERIFY NOW";
	return "FUTURE WORK";
}

export function buildNextPrompt(
	candidate: CandidateInput,
	status: FinalEvidenceStatus,
): string {
	if (status === "VERIFIED") return candidate.nextPrompt;
	const verification = candidate.verifyOrDo
		.replace(/^before changing anything,?\s*verify:\s*/iu, "")
		.trim();
	return `Before changing anything, verify: ${verification}\n\nIf confirmed: ${candidate.nextPrompt}`;
}

export function evaluateCandidate(
	candidate: CandidateInput,
	summary: EvidenceSummary,
	jev: JevObservationAnswers | undefined,
): CandidateEvaluation {
	const status = finalEvidenceStatus(candidate.evidenceStatus, summary, jev?.support);
	const strength = evidenceStrength(summary);
	const base = computeScore(candidate, strength, jev);
	const capped = applyGenericCap(base.total, jev, candidate.genericRisk);
	return {
		candidate,
		evidence: summary,
		finalEvidenceStatus: status,
		evidenceStrength: strength,
		score: { ...base, total: capped.total },
		genericCapApplied: capped.applied,
		...(capped.basis === undefined ? {} : { genericCapBasis: capped.basis }),
		classification: classify(candidate, capped.total, jev),
		nextPrompt: buildNextPrompt(candidate, status),
		...(jev === undefined ? {} : { jev }),
	};
}

export function sortEvaluations(evaluations: CandidateEvaluation[]): CandidateEvaluation[] {
	return [...evaluations].sort((left, right) => {
		if (right.score.total !== left.score.total) return right.score.total - left.score.total;
		if (right.evidenceStrength !== left.evidenceStrength) return right.evidenceStrength - left.evidenceStrength;
		const leftSeverity = left.jev?.severity ?? 0;
		const rightSeverity = right.jev?.severity ?? 0;
		if (rightSeverity !== leftSeverity) return rightSeverity - leftSeverity;
		if (right.candidate.impact !== left.candidate.impact) return right.candidate.impact - left.candidate.impact;
		return left.candidate.title.localeCompare(right.candidate.title);
	});
}

/**
 * Keep the highest-ranked member of each Jev duplicate cluster. Input is
 * already sorted; a lower-ranked observation is marked with the id it repeats
 * and removed from the ranking, never silently merged into another title.
 */
export function dropDuplicateEvaluations(evaluations: CandidateEvaluation[]): CandidateEvaluation[] {
	const seen = new Map<string, CandidateEvaluation>();
	const kept: CandidateEvaluation[] = [];
	for (const evaluation of evaluations) {
		const key = evaluation.candidate.id;
		if (seen.has(key)) continue;
		const duplicateOf = evaluation.duplicateOf;
		if (duplicateOf !== undefined && seen.has(duplicateOf)) {
			const original = seen.get(duplicateOf);
			if (original !== undefined) {
				original.duplicates = [...(original.duplicates ?? []), evaluation.candidate.id];
			}
			continue;
		}
		seen.set(key, evaluation);
		kept.push(evaluation);
	}
	return kept;
}
