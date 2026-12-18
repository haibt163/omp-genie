import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { buildDuplicateQuestions, buildTriageQuestions, buildTriageState, runJevTriage } from "../src/jev.ts";
import { buildEvidenceWindows } from "../src/context.ts";
import { evalConsentGranted } from "../src/eval-consent.ts";
import { verifyAllEvidence } from "../src/evidence.ts";
import { baseCandidate, baseInput, fakeProbe } from "./helpers.ts";
import { fakeAwsKey } from "./fake-secrets.ts";
import { isRecord } from "../src/guards.ts";

test("builds six typed questions per observation and never includes next prompts", () => {
	const input = baseInput({
		candidates: [
			baseCandidate({
				id: "a",
				nextPrompt: "secret next prompt",
				evidence: [{ kind: "file", path: "README.md", startLine: 1, endLine: 1, quote: fakeAwsKey }],
			}),
		],
	});
	const questions = buildTriageQuestions(input.candidates);
	assert.equal(Object.keys(questions).length, 6);
	assert.deepEqual(Object.keys(questions).sort(), [
		"a_actionable",
		"a_generic",
		"a_real_defect",
		"a_severity",
		"a_specific",
		"a_supported",
	]);
	const state = JSON.stringify(buildTriageState(input, input.candidates));
	assert.equal(state.includes("secret next prompt"), false);
	assert.equal(state.includes(fakeAwsKey), false);
	assert.match(state, /REDACTED/u);
});

test("sends a small verified context window and redacts it", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "genie-context-"));
	try {
		await fs.writeFile(
			path.join(dir, "src.js"),
			`const first = 1;\nconst key = "${fakeAwsKey}";\nconst third = 3;\nconst fourth = 4;\n`,
			"utf8",
		);
		const candidate = baseCandidate({
			id: "ctx",
			evidence: [{ kind: "file", path: "src.js", startLine: 2, endLine: 2, quote: fakeAwsKey }],
		});
		const input = baseInput({ candidates: [candidate] });
		const summaries = await verifyAllEvidence(input.candidates, dir);
		const windows = await buildEvidenceWindows(dir, input.candidates, summaries);
		const state = JSON.stringify(buildTriageState(input, input.candidates, windows));
		assert.match(state, /"context"/u);
		assert.match(state, /const fourth = 4/u);
		assert.equal(state.includes(fakeAwsKey), false);
		assert.match(state, /REDACTED/u);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});

test("builds duplicate questions only for observations after the first", () => {
	const observations = [baseCandidate({ id: "a" }), baseCandidate({ id: "b" }), baseCandidate({ id: "c" })];
	const questions = buildDuplicateQuestions(observations);
	assert.deepEqual(Object.keys(questions).sort(), ["b_duplicate_of", "c_duplicate_of"]);
});

test("keeps the distinct-observation choice separate from every valid candidate id", async () => {
	const candidates = ["none", "candidate_none", "__proto__", "last"].map(id => baseCandidate({ id }));
	const input = baseInput({ candidates });
	const probe = fakeProbe(candidates.map(candidate => candidate.id));
	const judgeHandle = probe.judge;
	const withCandidate = judgeHandle?.withCandidate;
	assert.ok(judgeHandle && withCandidate);
	judgeHandle.withCandidate = (run, options) => withCandidate((judge, kind) => run({
		judge: async (request, judgeOptions) => {
			if (!("last_duplicate_of" in request.questions)) return judge.judge(request, judgeOptions);
			const question = request.questions.last_duplicate_of;
			assert.ok(isRecord(question) && isRecord(question.criteria));
			assert.deepEqual(Object.keys(question.criteria), ["none", "candidate_none", "candidate_candidate_none", "candidate___proto__"]);
			assert.match(String(question.criteria.none), /distinct point/u);
			return {
				api: "typesafe", provider: "typesafe", model: "jev-1.14.0",
				answers: {
					candidate_none_duplicate_of: { type: "choice", choice: "none", probabilities: { none: 1 } },
					__proto___duplicate_of: { type: "choice", choice: "none", probabilities: { none: 1 } },
					last_duplicate_of: { type: "choice", choice: "candidate_none", probabilities: { candidate_none: 1 } },
				},
			};
		},
	}, kind), options);
	const result = await runJevTriage(probe, input, undefined);
	assert.deepEqual(result.clusters, [["none", "last"]]);
});

test("triages in chunks and clusters duplicates in code", async () => {
	const candidates = Array.from({ length: 9 }, (_, index) =>
		baseCandidate({ id: `o${index + 1}`, title: `Observation ${index + 1}` }),
	);
	const input = baseInput({ candidates });
	const probe = fakeProbe(candidates.map(candidate => candidate.id));
	const original = probe.judge?.withCandidate;
	assert.ok(original);
	let calls = 0;
	probe.judge = {
		withCandidate: async <T>(run: (judge: never, kind: string) => Promise<T>): Promise<T> => {
			calls += 1;
			const judge = {
				judge: async (request: { questions: Record<string, unknown> }) => {
					const answers: Record<string, unknown> = {};
					for (const id of Object.keys(request.questions)) {
						if (id.endsWith("_severity")) {
							answers[id] = {
								type: "choice",
								choice: "high",
								probabilities: { low: 0, medium: 0.2, high: 0.8, critical: 0 },
								confidence: 0.8,
							};
						} else if (id.endsWith("_duplicate_of")) {
							// o3 repeats o1; every other observation is distinct.
							const repeat = id === "o3_duplicate_of";
							answers[id] = {
								type: "choice",
								choice: repeat ? "candidate_o1" : "none",
								probabilities: repeat ? { none: 0.1, candidate_o1: 0.9 } : { none: 0.95, candidate_o1: 0.05 },
								confidence: 0.9,
							};
						} else if (id.endsWith("_supported")) {
							answers[id] = { type: "noul", noul: 0.2 };
						} else {
							answers[id] = { type: "noul", noul: 0.8 };
						}
					}
					return { api: "typesafe", provider: "typesafe", model: "jev-1.14.0", answers };
				},
			};
			return run(judge as never, "native");
		},
	};
	const triage = await runJevTriage(probe, input, undefined);
	assert.equal(calls, 3); // two triage chunks for nine observations + one duplicate pass
	assert.equal(triage.answers.size, 9);
	assert.equal(triage.answers.get("o1")?.support, 0.2);
	assert.deepEqual(triage.clusters, [["o1", "o3"]]);
	assert.equal(triage.requests, 3);
});

test("throws rather than returning partial answers", async () => {
	const input = baseInput({ candidates: [baseCandidate({ id: "a" })] });
	const probe = fakeProbe(["a"]);
	probe.judge = {
		withCandidate: async <T>(run: (judge: never, kind: string) => Promise<T>): Promise<T> =>
			run({ judge: async () => ({ api: "x", provider: "x", model: "x", answers: {} }) } as never, "native"),
	};
	await assert.rejects(runJevTriage(probe, input, undefined), /incomplete_judgment/u);
});

test("rejects invalid severity probabilities before scoring", async () => {
	const input = baseInput({ candidates: [baseCandidate({ id: "a" })] });
	const probe = fakeProbe(["a"]);
	const judgeHandle = probe.judge;
	const withCandidate = judgeHandle?.withCandidate;
	assert.ok(judgeHandle && withCandidate);
	judgeHandle.withCandidate = (run, options) => withCandidate((judge, kind) => run({
		judge: async (request, judgeOptions) => {
			const raw = await judge.judge(request, judgeOptions);
			assert.ok(raw.answers && typeof raw.answers === "object");
			return { ...raw, answers: { ...raw.answers, a_severity: { type: "choice", choice: "critical", probabilities: { critical: 10 } } } };
		},
	}, kind), options);
	await assert.rejects(runJevTriage(probe, input, undefined), /incomplete_judgment: .*a_severity/u);
});

test("rejects missing or malformed duplicate answers before reporting all IDs validated", async () => {
	const input = baseInput({ candidates: [baseCandidate({ id: "a" }), baseCandidate({ id: "b" })] });
	const probe = fakeProbe(["a", "b"]);
	const judgeHandle = probe.judge;
	const withCandidate = judgeHandle?.withCandidate;
	assert.ok(judgeHandle && withCandidate);
	for (const duplicateAnswer of [
		undefined,
		{ type: "choice", choice: "unknown", probabilities: { unknown: 1 } },
		{ type: "choice", choice: "none", probabilities: {} },
		{ type: "choice", choice: "candidate_a", probabilities: { candidate_a: Number.NaN } },
	]) {
		judgeHandle.withCandidate = (run, options) => withCandidate((judge, kind) => run({
			judge: (request, judgeOptions) => "b_duplicate_of" in request.questions
				? Promise.resolve({
					api: "typesafe",
					provider: "typesafe",
					model: "jev-1.14.0",
					answers: duplicateAnswer === undefined ? {} : { b_duplicate_of: duplicateAnswer },
				})
				: judge.judge(request, judgeOptions),
		}, kind), options);
		await assert.rejects(runJevTriage(probe, input, undefined), /incomplete_judgment: .*b_duplicate_of/u);
	}
});

test("rejects a different backend or route kind during duplicate checking", async () => {
	const input = baseInput({ candidates: [baseCandidate({ id: "a" }), baseCandidate({ id: "b" })] });
	const probe = fakeProbe(["a", "b"]);
	const judgeHandle = probe.judge;
	const withCandidate = judgeHandle?.withCandidate;
	assert.ok(judgeHandle && withCandidate);
	for (const [provider, duplicateKind] of [["fallback", "native"], ["typesafe", "text"]] as const) {
		let calls = 0;
		judgeHandle.withCandidate = (run, options) => withCandidate((judge, kind) => {
			calls += 1;
			if (calls === 1) return run(judge, kind);
			return run({
				judge: async (request, judgeOptions) => ({ ...await judge.judge(request, judgeOptions), provider }),
			}, duplicateKind);
		}, options);
		await assert.rejects(runJevTriage(probe, input, undefined), /mixed_judgment_attribution/u);
		assert.equal(calls, 2);
	}
});

test("eval consent requires both the environment flag and a marked temp fixture", async () => {
	const outside = path.join(process.cwd(), "not-a-fixture");
	assert.equal(evalConsentGranted(outside), false);
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "genie-consent-"));
	try {
		const previous = process.env.GENIE_EVAL_CONSENT;
		delete process.env.GENIE_EVAL_CONSENT;
		assert.equal(evalConsentGranted(dir), false);
		await fs.mkdir(path.join(dir, ".cache"), { recursive: true });
		await fs.writeFile(path.join(dir, ".cache", "genie-consent"), "");
		assert.equal(evalConsentGranted(dir), false);
		process.env.GENIE_EVAL_CONSENT = "1";
		assert.equal(evalConsentGranted(dir), true);
		await fs.writeFile(path.join(dir, ".genie-eval-fixture"), "");
		await fs.rm(path.join(dir, ".cache", "genie-consent"));
		assert.equal(evalConsentGranted(dir), false);
		if (previous === undefined) delete process.env.GENIE_EVAL_CONSENT;
		else process.env.GENIE_EVAL_CONSENT = previous;
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});
