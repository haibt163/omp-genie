import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { baseCandidate, baseInput, fakeContext, fakeProbe } from "./helpers.ts";
import { rankCandidates } from "../src/tool.ts";
import { parseGenieArgs } from "../src/safety.ts";
import type { GenieInput } from "../src/types.ts";

async function withProject(run: (cwd: string) => Promise<void>): Promise<void> {
	const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "omp-genie-tool-"));
	try {
		await fs.writeFile(path.join(cwd, "README.md"), "Hello project\n");
		await run(cwd);
	} finally {
		await fs.rm(cwd, { recursive: true, force: true });
	}
}

function options(probe = fakeProbe(["c1"])) {
	return {
		version: "19.2.1",
		probeJudge: async () => probe,
	};
}

test("degrades without calling the judge in headless mode", async () => {
	await withProject(async cwd => {
		const { ctx, ui } = fakeContext({ cwd, mode: "print", hasUI: false });
		let probed = false;
		const result = await rankCandidates(structuredClone(baseInput()), ctx, undefined, {
			version: "19.2.1",
			probeJudge: async () => {
				probed = true;
				return fakeProbe(["c1"]);
			},
		});
		assert.equal(result.ok, true);
		assert.equal(probed, false);
		assert.equal(ui.confirmCalls, 0);
		assert.match(result.report, /TypeSafe Jev:\*\* reduced mode/u);
		assert.match(result.report, /interactive consent is unavailable in this host mode/u);
	});
});

test("degrades when consent is declined", async () => {
	await withProject(async cwd => {
		const { ctx, ui } = fakeContext({ cwd, confirmResult: false });
		let judged = false;
		const probe = fakeProbe(["c1"]);
		const result = await rankCandidates(structuredClone(baseInput()), ctx, undefined, {
			version: "19.2.1",
			probeJudge: async () => {
				judged = true;
				return probe;
			},
		});
		assert.equal(result.ok, true);
		assert.equal(judged, true);
		assert.equal(ui.confirmCalls, 1);
		assert.match(result.report, /consent declined/u);
		assert.match(result.report, /TypeSafe Jev:\*\* reduced mode/u);
	});
});

test("reports the actual backend after affirmative consent", async () => {
	await withProject(async cwd => {
		const { ctx, ui } = fakeContext({ cwd, confirmResult: true });
		const result = await rankCandidates(structuredClone(baseInput()), ctx, undefined, options());
		assert.equal(result.ok, true);
		assert.equal(ui.confirmCalls, 1);
		assert.match(result.report, /TypeSafe Jev triage used/u);
		assert.match(result.report, /typesafe/u);
		assert.match(result.report, /Real defect/u);
		assert.match(result.report, /Generic advice/u);
		assert.match(result.report, /Not included in OMP session totals/u);
		const judge = result.details.judge;
		assert.equal(typeof judge, "object");
		if (typeof judge === "object" && judge !== null && "status" in judge) {
			assert.equal(judge.status, "judged");
		}
		const gate = result.details.gate as { abstained?: boolean; cleared?: number } | undefined;
		assert.equal(typeof gate, "object");
		assert.equal(gate?.abstained, false);
		assert.equal(gate?.cleared, 1);
	});
});

test("degrades when the judge fails", async () => {
	await withProject(async cwd => {
		const { ctx } = fakeContext({ cwd, confirmResult: true });
		const result = await rankCandidates(
			structuredClone(baseInput()),
			ctx,
			undefined,
			options(fakeProbe(["c1"], { fail: true })),
		);
		assert.equal(result.ok, true);
		assert.match(result.report, /TypeSafe Jev triage failed \(judge failed\)/u);
	});
});

test("omits a candidate the judge does not support", async () => {
	await withProject(async cwd => {
		const { ctx } = fakeContext({ cwd, confirmResult: true });
		const result = await rankCandidates(
			structuredClone(baseInput()),
			ctx,
			undefined,
			options(fakeProbe(["c1"], { support: 0.1 })),
		);
		assert.equal(result.ok, true);
		assert.match(result.report, /No observation cleared the calibrated Jev bar/u);
		const gate = result.details.gate as { abstained?: boolean; rejected?: number } | undefined;
		assert.equal(typeof gate, "object");
		assert.equal(gate?.abstained, true);
		assert.equal(gate?.rejected, 1);
	});
});

test("omits a generic candidate at the calibrated bar", async () => {
	await withProject(async cwd => {
		const { ctx } = fakeContext({ cwd, confirmResult: true });
		const input = baseInput({
			candidates: [baseCandidate({ id: "c1", impact: 5, alignment: 5, feasibility: 5 })],
		});
		const result = await rankCandidates(
			structuredClone(input),
			ctx,
			undefined,
			options(fakeProbe(["c1"], { generic: 0.9 })),
		);
		assert.equal(result.ok, true);
		assert.match(result.report, /No observation cleared the calibrated Jev bar/u);
	});
});

test("shows fewer than three when only one candidate clears the bar", async () => {
	await withProject(async cwd => {
		const { ctx } = fakeContext({ cwd, confirmResult: true });
		const input = baseInput({
			candidates: [
				baseCandidate({ id: "pass", title: "Pass" }),
				baseCandidate({ id: "fail", title: "Fail" }),
			],
		});
		const probe = fakeProbe(["pass", "fail"], {
			realDefectFor: id => (id === "fail" ? 0.1 : 0.9),
		});
		const result = await rankCandidates(structuredClone(input), ctx, undefined, {
			version: "19.2.1",
			probeJudge: async () => probe,
		});
		assert.equal(result.ok, true);
		assert.equal((result.report.match(/^## \d+\. /gmu) ?? []).length, 1);
		assert.match(result.report, /Calibrated abstention:\*\* 1 observation\(s\) below the Jev bar/u);
	});
});

test("rejects oversize judge evidence before consent", async () => {
	await withProject(async cwd => {
		const { ctx, ui } = fakeContext({ cwd, confirmResult: true });
		const big = "x".repeat(800);
		const input: GenieInput = baseInput({
			candidates: Array.from({ length: 8 }, (_, index) =>
				baseCandidate({
					id: `c${index + 1}`,
					title: `Candidate ${index + 1}`,
					observed: big,
					whyItMatters: big,
					verifyOrDo: big,
					evidence: Array.from({ length: 6 }, () => ({
						kind: "file" as const,
						path: "README.md",
						startLine: 1,
						endLine: 1,
						quote: "y".repeat(400),
					})),
				}),
			),
		});
		const result = await rankCandidates(
			structuredClone(input),
			ctx,
			undefined,
			options(fakeProbe(["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"])),
		);
		assert.equal(result.ok, false);
		assert.match(result.report, /sanitised Jev batch is .* limit is 32768/u);
		assert.equal(ui.confirmCalls, 0);
	});
});

test("rejects a judge answer from the active model", async () => {
	await withProject(async cwd => {
		const { ctx } = fakeContext({
			cwd,
			confirmResult: true,
			model: { provider: "typesafe", id: "jev-1.14.0" },
		});
		const result = await rankCandidates(
			structuredClone(baseInput()),
			ctx,
			undefined,
			options(fakeProbe(["c1"])),
		);
		assert.equal(result.ok, true);
		assert.match(result.report, /judge answered with the active model/u);
	});
});

test("rejects subagents and handles zero candidates", async () => {
	await withProject(async cwd => {
		const sub = fakeContext({ cwd, kind: "sub" });
		const subResult = await rankCandidates(structuredClone(baseInput()), sub.ctx, undefined, options());
		assert.equal(subResult.ok, false);
		assert.match(subResult.report, /main session/u);

		const main = fakeContext({ cwd });
		const empty = baseInput({ candidates: [] });
		const emptyResult = await rankCandidates(structuredClone(empty), main.ctx, undefined, options());
		assert.equal(emptyResult.ok, true);
		assert.match(emptyResult.report, /No evidence-backed observations/u);
		assert.equal(main.ui.confirmCalls, 0);
	});
});

test("verification is not a mode and unknown options are rejected", () => {
	const result = parseGenieArgs("--verify");
	assert.equal(result.ok, false);
	if (!result.ok) assert.match(result.error, /Unknown option/u);
});

test("discloses an untested OMP version and the configured fallback candidates", async () => {
	await withProject(async cwd => {
		const { ctx, ui } = fakeContext({ cwd, confirmResult: true });
		const probe = {
			...fakeProbe(["c1"]),
			untestedVersion: true,
			versionWarning: "UNTESTED OMP VERSION 19.3.0; the judge adapter is validated only on 19.2.1",
			fallbacks: [
				{
					provider: "typesafe",
					id: "jev-1.14.0",
					api: "test",
					baseUrl: "https://judge.example/v1",
				},
				{
					provider: "fallback-provider",
					id: "fallback-model",
					api: "openai-completions",
					baseUrl: "https://fallback.example/v1?key=secret",
				},
			],
			fallbackSource: "OMP's judge model-role chain",
		};
		const result = await rankCandidates(structuredClone(baseInput()), ctx, undefined, {
			version: "19.3.0",
			probeJudge: async () => probe,
		});
		assert.equal(result.ok, true);
		assert.match(ui.confirmMessage ?? "", /UNTESTED OMP VERSION 19\.3\.0/u);
		assert.match(ui.confirmMessage ?? "", /Configured candidates OMP may try next/u);
		assert.match(ui.confirmMessage ?? "", /fallback-provider\/fallback-model/u);
		assert.match(ui.confirmMessage ?? "", /fallback\.example/u);
		assert.doesNotMatch(ui.confirmMessage ?? "", /key=secret/u);
		assert.match(result.report, /Jev compatibility:\*\* UNTESTED OMP VERSION 19\.3\.0/u);
	});
});
