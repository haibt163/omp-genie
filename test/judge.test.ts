import assert from "node:assert/strict";
import { test } from "node:test";
import { describeJudgeFailure, endpointHost, isTestedJudgeVersion } from "../src/judge.ts";

test("records the tested OMP version without gating on the minor", () => {
	assert.equal(isTestedJudgeVersion("19.2.1"), true);
	assert.equal(isTestedJudgeVersion("19.2.9"), false);
	assert.equal(isTestedJudgeVersion("19.3.0"), false);
	assert.equal(isTestedJudgeVersion("20.0.0"), false);
	assert.equal(isTestedJudgeVersion("omp/19.2.1"), false);
});

test("sanitises endpoint disclosure to a host without credentials or path", () => {
	assert.equal(endpointHost("https://user:secret@api.example.test/v1?key=abc"), "api.example.test");
	assert.equal(endpointHost("http://127.0.0.1:8080/v1"), "127.0.0.1:8080");
	assert.equal(endpointHost("file:///etc/passwd"), undefined);
	assert.equal(endpointHost("not a url"), undefined);
});

test("describes judge failures without leaking response text", () => {
	assert.match(describeJudgeFailure(new Error("incomplete_judgment")), /incomplete/u);
	assert.match(describeJudgeFailure(new Error("judgment: no judge model available")), /no judge model/u);
	assert.match(describeJudgeFailure(new Error("judgment: every judge candidate failed: x")), /every judge/u);
	assert.match(describeJudgeFailure(new Error("unattributed_judgment")), /did not identify/u);
	assert.equal(describeJudgeFailure(new Error("https://secret.example/?key=abc")), "independent judge request failed");
});
