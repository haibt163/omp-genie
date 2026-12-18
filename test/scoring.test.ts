import assert from "node:assert/strict";
import { test } from "node:test";
import { baseCandidate } from "./helpers.ts";
import {
	applyGenericCap,
	applyJevGate,
	buildNextPrompt,
	classify,
	clearsJevGate,
	computeScore,
	dropDuplicateEvaluations,
	evidenceStrength,
	finalEvidenceStatus,
	sortEvaluations,
	evaluateCandidate,
} from "../src/scoring.ts";
import type { EvidenceSummary, JevObservationAnswers } from "../src/types.ts";

function summary(quoteCount: number, rangeCount: number, failedCount = 0): EvidenceSummary {
	return { quoteCount, rangeCount, failedCount, checks: [] };
}

function jev(overrides: Partial<JevObservationAnswers> = {}): JevObservationAnswers {
	return {
		realDefect: 0.9,
		specific: 0.85,
		support: 0.9,
		generic: 0.15,
		actionable: 0.8,
		severity: 0.66,
		...overrides,
	};
}

test("maps citation counts to evidence strength", () => {
	assert.equal(evidenceStrength(summary(0, 0)), 1);
	assert.equal(evidenceStrength(summary(0, 1)), 2);
	assert.equal(evidenceStrength(summary(0, 2)), 3);
	assert.equal(evidenceStrength(summary(1, 0)), 3);
	assert.equal(evidenceStrength(summary(2, 0)), 4);
	assert.equal(evidenceStrength(summary(3, 0)), 5);
});

test("computes the Jev-mode weighted score", () => {
	const score = computeScore(
		baseCandidate({ impact: 5, alignment: 5, feasibility: 5 }),
		5,
		jev({ specific: 1, support: 1, actionable: 1, severity: 1, generic: 0.15 }),
	);
	assert.equal(score.total, 100);
	assert.equal(score.jevSpecificity, 15);
	assert.equal(score.jevSupport, 15);
	assert.equal(score.jevActionable, 10);
	assert.equal(score.jevSeverity, 15);
	assert.equal(score.evidence, 25);
	assert.equal(score.mainModel, 20);
});

test("computes the reduced-mode score without Jev", () => {
	const score = computeScore(baseCandidate({ impact: 5, alignment: 5, feasibility: 5 }), 5, undefined);
	assert.equal(score.total, 100);
	assert.equal(score.jevSpecificity, undefined);
	assert.equal(score.evidence, 40);
	assert.equal(score.mainModel, 60);
});

test("downgrades claimed status from code-side checks and weak Jev support", () => {
	assert.equal(finalEvidenceStatus("VERIFIED", summary(0, 0), undefined), "UNVERIFIED");
	assert.equal(finalEvidenceStatus("VERIFIED", summary(1, 0), undefined), "VERIFIED");
	assert.equal(finalEvidenceStatus("VERIFIED", summary(1, 0, 1), undefined), "CONFLICTING / INSUFFICIENT");
	assert.equal(finalEvidenceStatus("UNVERIFIED", summary(1, 0), undefined), "UNVERIFIED");
	assert.equal(finalEvidenceStatus("VERIFIED", summary(1, 0), 0.2), "CONFLICTING / INSUFFICIENT");
	assert.equal(finalEvidenceStatus("VERIFIED", summary(1, 0), 0.45), "UNVERIFIED");
});

test("applies the generic cap only with the correct basis", () => {
	assert.deepEqual(applyGenericCap(80, jev({ generic: 0.7 }), 0), {
		total: 40,
		applied: true,
		basis: "independent",
	});
	assert.deepEqual(applyGenericCap(80, undefined, 0.8), {
		total: 40,
		applied: true,
		basis: "self_assessment",
	});
	assert.deepEqual(applyGenericCap(80, jev({ generic: 0.3 }), 0.9), { total: 80, applied: false });
});

test("classifies owner decisions before technical fixes", () => {
	const owner = baseCandidate({ ownerDecision: { question: "Choose a deployment target?", options: ["A", "B"] } });
	assert.equal(classify(owner, 80, jev()), "OWNER DECISION REQUIRED");
	assert.equal(classify(owner, 40, jev()), "FUTURE WORK");
	assert.equal(classify(baseCandidate({ impact: 4 }), 80, jev({ severity: 0.7 })), "MUST FIX / VERIFY NOW");
	assert.equal(classify(baseCandidate({ impact: 3 }), 80, jev({ severity: 0.4 })), "FUTURE WORK");
	assert.equal(classify(baseCandidate({ impact: 4 }), 80, undefined), "MUST FIX / VERIFY NOW");
});

test("prefixes unverified prompts with verification", () => {
	const candidate = baseCandidate({ verifyOrDo: "Run the startup command." });
	assert.equal(buildNextPrompt(candidate, "VERIFIED"), candidate.nextPrompt);
	assert.match(buildNextPrompt(candidate, "UNVERIFIED"), /^Before changing anything, verify: Run the startup command\./u);
	assert.match(buildNextPrompt(candidate, "CONFLICTING / INSUFFICIENT"), /If confirmed:/u);
});

test("evaluates and sorts candidates with Jev answers", () => {
	const low = evaluateCandidate(
		baseCandidate({ id: "low", title: "Low", impact: 2, alignment: 2, feasibility: 2 }),
		summary(0, 0),
		undefined,
	);
	const high = evaluateCandidate(
		baseCandidate({ id: "high", title: "High", impact: 5, alignment: 5, feasibility: 5 }),
		summary(2, 0),
		jev(),
	);
	assert.equal(high.finalEvidenceStatus, "VERIFIED");
	assert.equal(high.classification, "MUST FIX / VERIFY NOW");
	assert.equal(sortEvaluations([low, high])[0]?.candidate.id, "high");
});

test("gates observations on every Jev probability", () => {
	assert.equal(clearsJevGate(jev()), true);
	assert.equal(clearsJevGate(undefined), true);
	for (const patch of [
		{ realDefect: 0.1 },
		{ support: 0.1 },
		{ specific: 0.1 },
		{ generic: 0.9 },
		{ actionable: 0.1 },
	]) {
		assert.equal(clearsJevGate(jev(patch)), false, JSON.stringify(patch));
	}
});

test("deduplication keeps the highest-ranked member even when the cluster starts elsewhere", () => {
	const first = evaluateCandidate(baseCandidate({ id: "first" }), summary(0, 0), jev());
	const higher = evaluateCandidate(baseCandidate({ id: "higher" }), summary(2, 0), jev());
	const other = evaluateCandidate(baseCandidate({ id: "other" }), summary(1, 0), jev());
	higher.duplicateOf = first.candidate.id;
	const kept = dropDuplicateEvaluations(sortEvaluations([first, higher, other]));
	assert.deepEqual(kept.map(evaluation => evaluation.candidate.id), ["higher", "other"]);
	assert.deepEqual(higher.duplicates, ["first"]);
	assert.equal(higher.duplicateOf, undefined);
	assert.equal(first.duplicateOf, "higher");
});

test("keeps only candidates that clear the gate and preserves order", () => {
	const pass = evaluateCandidate(baseCandidate({ id: "pass", title: "Pass" }), summary(1, 0), jev());
	const fail = evaluateCandidate(
		baseCandidate({ id: "fail", title: "Fail" }),
		summary(1, 0),
		jev({ realDefect: 0.1 }),
	);
	const result = applyJevGate([pass, fail]);
	assert.deepEqual(result.kept.map(evaluation => evaluation.candidate.id), ["pass"]);
	assert.deepEqual(result.rejected.map(evaluation => evaluation.candidate.id), ["fail"]);
});
