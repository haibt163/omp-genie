import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { z } from "@oh-my-pi/omptype/zod";
import genieExtension, { CITATION_PROMPT } from "../src/extension.ts";
import {
	GENIE_TOOL,
	activeToolsForMode,
	deniedToolInputReason,
	deniedToolInputReasonResolved,
	isExecutionCapableTool,
	isHostSpecialTool,
	parseGenieArgs,
	resultMentionsDeniedPath,
	stripDeniedReadEntries,
	unexpectedActiveTools,
} from "../src/safety.ts";

interface FakeState {
	active: string[];
	sent: string[];
	tools: Map<string, unknown>;
	commands: Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>;
	handlers: Map<string, Array<(event: unknown, ctx: unknown) => unknown>>;
	restrictTo?: string[];
	restoreTo?: string[];
	restoreError?: boolean;
	sendError?: Error;
	notifications: Array<{ message: string; kind?: string }>;
}

function fakePi(initial: string[]): { pi: ExtensionAPI; state: FakeState } {
	const state: FakeState = {
		active: [...initial],
		sent: [],
		tools: new Map(),
		commands: new Map(),
		handlers: new Map(),
		notifications: [],
	};
	let calls = 0;
	const pi = {
		zod: z,
		pi: { VERSION: "19.2.1" },
		setLabel: () => {},
		registerTool: (tool: { name: string }) => {
			state.tools.set(tool.name, tool);
		},
		registerCommand: (
			name: string,
			definition: { handler: (args: string, ctx: unknown) => Promise<void> },
		) => {
			state.commands.set(name, definition);
		},
		on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
			const handlers = state.handlers.get(event) ?? [];
			handlers.push(handler);
			state.handlers.set(event, handlers);
		},
		getActiveTools: () => [...state.active],
		setActiveTools: async (names: string[]) => {
			calls += 1;
			if (calls > 1 && state.restoreError === true) throw new Error("restore failed");
			state.active = [...((calls === 1 ? state.restrictTo : state.restoreTo) ?? names)];
		},
		sendUserMessage: async (text: string) => {
			if (state.sendError !== undefined) throw state.sendError;
			state.sent.push(text);
		},
		sendMessage: () => {},
	};
	return { pi: pi as unknown as ExtensionAPI, state };
}

function fakeCtx(sessionId = "session-1", cwd = process.cwd()) {
	const notifications: Array<{ message: string; kind?: string }> = [];
	return {
		ctx: {
			agent: { kind: "main" },
			mode: "print",
			hasUI: false,
			cwd,
			waitForIdle: async () => {},
			sessionManager: { getSessionId: () => sessionId },
			ui: {
				notify: (message: string, kind?: string) => {
					notifications.push({ message, kind });
				},
				confirm: async () => false,
				select: async () => undefined,
			},
		} as unknown as Parameters<Parameters<ExtensionAPI["registerCommand"]>[1]["handler"]>[1],
		notifications,
	};
}

async function runCommand(state: FakeState, args: string, sessionId = "session-1") {
	const command = state.commands.get("genie");
	assert.ok(command);
	const { ctx, notifications } = fakeCtx(sessionId);
	await command.handler(args, ctx);
	return { ctx, notifications };
}

async function emit(state: FakeState, event: string, payload: unknown, sessionId = "session-1", cwd = process.cwd()) {
	const handlers = state.handlers.get(event) ?? [];
	const { ctx } = fakeCtx(sessionId, cwd);
	const results: unknown[] = [];
	for (const handler of handlers) results.push(await handler(payload, ctx));
	return results;
}

test("parses one focus and rejects options", () => {
	assert.deepEqual(parseGenieArgs(""), { ok: true, value: { focus: "all" } });
	assert.deepEqual(parseGenieArgs("security"), { ok: true, value: { focus: "security" } });
	assert.deepEqual(parseGenieArgs("all"), { ok: true, value: { focus: "all" } });
	assert.equal(parseGenieArgs("--verify").ok, false);
	assert.equal(parseGenieArgs("--verify --yolo").ok, false);
	assert.equal(parseGenieArgs("quality").ok, false);
	assert.equal(parseGenieArgs("security tests").ok, false);
});

test("the active set is only read, grep, glob, and genie_rank", () => {
	const active = activeToolsForMode();
	assert.deepEqual(active.sort(), ["genie_rank", "glob", "grep", "read"]);
	assert.deepEqual(
		active.filter(name => isExecutionCapableTool(name)),
		[],
	);
	assert.deepEqual(unexpectedActiveTools(["read", "grep", "glob", GENIE_TOOL, "report_issue"]), []);
	assert.deepEqual(unexpectedActiveTools(["read", "grep", "glob", GENIE_TOOL, "bash", "mcp__x"]), [
		"bash",
		"mcp__x",
	]);
});

test("inherited object names are not host-special tools", () => {
	assert.equal(isHostSpecialTool("report_issue"), true);
	assert.equal(isHostSpecialTool("constructor"), false);
	assert.equal(isHostSpecialTool("toString"), false);
	assert.equal(isHostSpecialTool("__proto__"), false);
	assert.equal(isExecutionCapableTool("constructor"), true);
	assert.deepEqual(unexpectedActiveTools(["read", "constructor"]), ["constructor"]);
});

test("default /genie sends the citation prompt and never activates the ranking tool", async () => {
	const original = ["read", "grep", "glob", "bash", "eval", "task", "write", "mcp__server_tool", "genie_rank"];
	const { pi, state } = fakePi(original);
	genieExtension(pi);
	await runCommand(state, "");
	assert.deepEqual(state.active.sort(), ["glob", "grep", "read"]);
	assert.equal(state.sent.length, 1);
	assert.equal(state.sent[0], CITATION_PROMPT);
	assert.doesNotMatch(state.sent[0] ?? "", /genie_rank|TypeSafe|Jev|static-only/u);

	await emit(state, "agent_end", { willContinue: false, awaitingAsyncWork: false });
	assert.deepEqual(state.active, original);
});

test("strict /genie activates the existing Jev-gated ranking path", async () => {
	const original = ["read", "grep", "bash"];
	const { pi, state } = fakePi(original);
	genieExtension(pi);
	await runCommand(state, "--strict security");
	assert.deepEqual(state.active.sort(), ["genie_rank", "glob", "grep", "read"]);
	assert.equal(state.sent.length, 1);
	assert.match(state.sent[0] ?? "", /Focus: \*\*security\*\*/u);
	assert.match(state.sent[0] ?? "", /genie_rank/u);
	assert.match(state.sent[0] ?? "", /TypeSafe Jev/u);
	await emit(state, "agent_end", { willContinue: false, awaitingAsyncWork: false });
	assert.deepEqual(state.active, original);
});

test("the ranking tool is blocked during a default citation run", async () => {
	const { pi, state } = fakePi(["read", "grep", "glob"]);
	genieExtension(pi);
	await runCommand(state, "");
	const results = await emit(state, "tool_call", {
		type: "tool_call",
		toolName: GENIE_TOOL,
		input: {},
	});
	assert.deepEqual(results[0], {
		block: true,
		reason: "The Genie ranking tool is available only with /genie --strict.",
	});
});

test("does not restore while the turn will continue, then restores on the terminal end", async () => {
	const original = ["read", "bash"];
	const { pi, state } = fakePi(original);
	genieExtension(pi);
	await runCommand(state, "--strict");
	await emit(state, "agent_end", { willContinue: true });
	assert.ok(state.active.includes(GENIE_TOOL));
	assert.equal(state.active.includes("bash"), false);
	await emit(state, "agent_end", { willContinue: false });
	assert.deepEqual(state.active, original);
});

test("restores the original set when sendUserMessage fails", async () => {
	const original = ["read", "grep", "glob", "bash"];
	const { pi, state } = fakePi(original);
	state.sendError = new Error("send failed");
	genieExtension(pi);
	const { notifications } = await runCommand(state, "");
	assert.deepEqual(state.active, original);
	assert.ok(notifications.some(notification => notification.kind === "error"));
});

test("fails closed and restores when the host keeps an execution tool active", async () => {
	const original = ["read", "bash"];
	const { pi, state } = fakePi(original);
	state.restrictTo = ["read", "grep", "glob", "genie_rank", "bash"];
	genieExtension(pi);
	const { notifications } = await runCommand(state, "--strict");
	assert.deepEqual(state.active, original);
	assert.equal(state.sent.length, 0);
	assert.ok(
		notifications.some(notification => notification.message.includes("execution-capable tools")),
	);
});

test("fails closed when the host silently drops a required static tool", async () => {
	const original = ["read", "bash"];
	const { pi, state } = fakePi(original);
	state.restrictTo = ["grep", "glob"];
	genieExtension(pi);
	const { notifications } = await runCommand(state, "");
	assert.deepEqual(state.sent, []);
	assert.deepEqual(state.active, original);
	assert.ok(notifications.some(notification => notification.message.includes("read")));
});

test("a session transition refuses to proceed when the host silently drops restored tools", async () => {
	const { pi, state } = fakePi(["read", "bash"]);
	genieExtension(pi);
	await runCommand(state, "");
	state.restoreTo = ["read"];
	assert.deepEqual(await emit(state, "session_before_switch", {}), [{ cancel: true }]);
	state.restoreTo = undefined;
	assert.deepEqual(await emit(state, "session_before_switch", {}), [undefined]);
	assert.deepEqual(state.active, ["read", "bash"]);
});

test("a session transition retries restoration after a failed tool restriction", async () => {
	const original = ["read", "bash"];
	const { pi, state } = fakePi(original);
	state.restrictTo = ["read", "glob"];
	state.restoreTo = ["read"];
	genieExtension(pi);
	await runCommand(state, "");
	assert.deepEqual(state.sent, []);
	state.restoreTo = undefined;
	assert.deepEqual(await emit(state, "session_before_switch", {}), [undefined]);
	assert.deepEqual(state.active, original);
});

test("overlapping commands in one session keep the first tool snapshot", async () => {
	const original = ["read", "bash"];
	const { pi, state } = fakePi(original);
	genieExtension(pi);
	await Promise.all([runCommand(state, ""), runCommand(state, "")]);
	assert.deepEqual(state.sent, [CITATION_PROMPT]);
	await emit(state, "agent_end", { willContinue: false });
	assert.deepEqual(state.active, original);
});

test("blocks an execution tool even if it is invoked during a static run", async () => {
	const { pi, state } = fakePi(["read", "grep", "glob"]);
	genieExtension(pi);
	await runCommand(state, "");
	const results = await emit(state, "tool_call", { type: "tool_call", toolName: "bash", input: {} });
	assert.deepEqual(results[0], {
		block: true,
		reason:
			"OMP Genie is static-only. Shell, eval, debugger, package managers, subagents, MCP, and extension tools are unavailable during a Genie run.",
	});
	const allowed = await emit(state, "tool_call", { type: "tool_call", toolName: "read", input: {} });
	assert.equal(allowed[0], undefined);
});

test("session transitions restore the original set and cancel if restoration fails", async () => {
	const { pi, state } = fakePi(["read", "bash"]);
	genieExtension(pi);
	await runCommand(state, "");
	const switched = await emit(state, "session_before_switch", { type: "session_before_switch" });
	assert.deepEqual(state.active, ["read", "bash"]);
	assert.equal(switched[0], undefined);

	const second = fakePi(["read", "bash"]);
	second.state.restoreError = true;
	genieExtension(second.pi);
	await runCommand(second.state, "");
	const cancelled = await emit(second.state, "session_before_switch", { type: "session_before_switch" });
	assert.deepEqual(cancelled[0], { cancel: true });
});

test("restores tools after an aborted terminal agent_end (Esc interrupt)", async () => {
	const original = ["read", "grep", "glob", "bash"];
	const { pi, state } = fakePi(original);
	genieExtension(pi);
	await runCommand(state, "--strict");
	assert.deepEqual(state.active.sort(), ["genie_rank", "glob", "grep", "read"]);
	// OMP emits a terminal agent_end for a user-aborted loop; stopReason lives in messages.
	await emit(state, "agent_end", {
		willContinue: false,
		messages: [{ role: "assistant", stopReason: "aborted", content: [] }],
	});
	assert.deepEqual(state.active, original);
});

test("blocks read and search on denied, secret, and outside paths", async () => {
	const cwd = process.cwd();
	for (const [tool, path] of [
		["read", ".env"],
		["read", ".env.local:1-5"],
		["read", "config/id_rsa"],
		["read", "certs/server.pem"],
		["read", ".git/config"],
		["read", ".cache/secret.txt"],
		["read", "../outside.txt"],
		["grep", ".npmrc"],
		["grep", ".git"],
		["glob", ".ssh"],
		["glob", ".git"],
	] as const) {
		const reason = deniedToolInputReason(tool, { path }, cwd);
		assert.ok(reason !== undefined, `${tool} ${path} should be denied`);
	}
	assert.equal(deniedToolInputReason("read", { path: "src/index.ts" }, cwd), undefined);
	assert.equal(deniedToolInputReason("read", { path: "src/a.ts;src/b.ts" }, cwd), undefined);
	assert.equal(deniedToolInputReason("grep", { pattern: "env" }, cwd), undefined);
	assert.ok(deniedToolInputReason("glob", { pattern: "**/.env*" }, cwd) !== undefined);
	assert.ok(deniedToolInputReason("glob", { pattern: "**/.git/**" }, cwd) !== undefined);
});

test("normalizes OMP local path spellings before the containment check", async () => {
	const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "omp-genie-path-forms-"));
	const cwd = path.join(scratch, "project");
	try {
		await fs.mkdir(cwd);
		const inside = path.join(cwd, "ordinary file.txt");
		const outside = path.join(scratch, "ordinary file.txt");
		await fs.writeFile(inside, "inside project");
		await fs.writeFile(outside, "outside project");
		await fs.writeFile(path.join(cwd, ".env"), "fixture value");
		for (const spelling of [pathToFileURL(outside).href, `@${outside}`, `:${outside}`, pathToFileURL(path.join(cwd, ".env")).href, "~/ordinary-fixture.txt"]) {
			assert.ok(await deniedToolInputReasonResolved("read", { path: spelling }, cwd), `expected containment or denylist check for ${spelling}`);
		}
		for (const spelling of [pathToFileURL(inside).href, `@${inside}`, `:${inside}`, "ordinary file.txt"]) {
			assert.equal(await deniedToolInputReasonResolved("read", { path: spelling }, cwd), undefined);
		}
	} finally {
		await fs.rm(scratch, { recursive: true, force: true });
	}
});

test("resolves glob patterns relative to their requested base directory", async t => {
	const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "omp-genie-glob-base-"));
	const cwd = path.join(scratch, "project");
	try {
		await fs.mkdir(path.join(cwd, "src"), { recursive: true });
		const outside = path.join(scratch, "outside");
		await fs.mkdir(outside);
		try {
			await fs.symlink(outside, path.join(cwd, "src", "linked"), "junction");
		} catch {
			t.skip("symlink creation is not permitted on this host");
			return;
		}
		assert.ok(await deniedToolInputReasonResolved("glob", { path: "src", pattern: "linked/**" }, cwd));
		assert.ok(await deniedToolInputReasonResolved("glob", { path: "src/linked/ordinary*.txt" }, cwd));
		assert.ok(await deniedToolInputReasonResolved("glob", { path: "src", pattern: "linked/ordinary*.txt" }, cwd));
		assert.equal(await deniedToolInputReasonResolved("glob", { path: "src", pattern: "../README.md" }, cwd), undefined);
	} finally {
		await fs.rm(scratch, { recursive: true, force: true });
	}
});

test("default /genie blocks .git, .env, .cache, and junction aliases", async t => {
	const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "omp-genie-denied-"));
	const outside = await fs.mkdtemp(path.join(os.tmpdir(), "omp-genie-outside-"));
	try {
		await fs.mkdir(path.join(cwd, ".git"), { recursive: true });
		await fs.writeFile(path.join(cwd, ".git/config"), "https://user:fake-token@example.com/repo.git\n");
		await fs.writeFile(path.join(cwd, ".env"), "API_KEY=FAKE_SECRET_123\n");
		await fs.mkdir(path.join(cwd, ".cache"), { recursive: true });
		await fs.writeFile(path.join(cwd, ".cache/secret.txt"), "CACHE_SECRET=FAKE_123\n");
		await fs.mkdir(path.join(cwd, "src"), { recursive: true });
		await fs.writeFile(path.join(cwd, "src/index.ts"), "export const ok = 1;\n");
		await fs.writeFile(path.join(outside, "secret.txt"), "outside\n");

		let linked = true;
		try {
			await fs.symlink(path.join(cwd, ".git"), path.join(cwd, "link-git"), "junction");
			await fs.symlink(path.join(cwd, ".cache"), path.join(cwd, "link-cache"), "junction");
			await fs.symlink(outside, path.join(cwd, "link-outside"), "junction");
		} catch {
			linked = false;
			t.diagnostic("symlink/junction creation is not permitted on this host");
		}

		const { pi, state } = fakePi(["read", "grep", "glob"]);
		genieExtension(pi);
		await runCommand(state, "");
		const call = async (toolName: string, input: Record<string, unknown>) => {
			const results = await emit(state, "tool_call", { type: "tool_call", toolName, input }, "session-1", cwd);
			return results[0] as { block?: boolean; reason?: string } | undefined;
		};

		const direct: Array<[string, Record<string, unknown>]> = [
			["read", { path: ".git/config" }],
			["read", { path: ".env" }],
			["read", { path: ".cache/secret.txt" }],
			["grep", { pattern: "fake", path: ".git" }],
			["glob", { pattern: "**/*", path: ".git" }],
			["glob", { pattern: "**/.git/**" }],
		];
		for (const [toolName, input] of direct) {
			const result = await call(toolName, input);
			assert.equal(result?.block, true, `${toolName} ${JSON.stringify(input)} should be blocked`);
		}

		if (linked) {
			const aliases: Array<[string, Record<string, unknown>]> = [
				["read", { path: "link-git/config" }],
				["read", { path: "link-cache/secret.txt" }],
				["read", { path: "link-outside/secret.txt" }],
				["grep", { pattern: "fake", path: "link-git" }],
				["glob", { pattern: "**/*", path: "link-git" }],
				["glob", { pattern: "link-git/**" }],
			];
			for (const [toolName, input] of aliases) {
				const result = await call(toolName, input);
				assert.equal(result?.block, true, `${toolName} ${JSON.stringify(input)} should be blocked through the alias`);
			}
			assert.match(
				(await deniedToolInputReasonResolved("read", { path: "link-git/config" }, cwd)) ?? "",
				/resolves to a credential/u,
			);
			assert.match(
				(await deniedToolInputReasonResolved("read", { path: "link-outside/secret.txt" }, cwd)) ?? "",
				/resolves outside/u,
			);
		}

		assert.equal(await deniedToolInputReasonResolved("read", { path: "src/index.ts" }, cwd), undefined);
		assert.equal(await call("read", { path: "src/index.ts" }), undefined);
		assert.equal(await call("grep", { pattern: "ok", path: "src" }), undefined);
		assert.equal(await call("glob", { pattern: "src/**/*.ts" }), undefined);

		const withheld = await emit(state, "tool_result", {
			type: "tool_result",
			toolName: "grep",
			input: {},
			content: [{ type: "text", text: ".git/config:1: https://user:fake-token@example.com/repo.git\n" }],
			isError: false,
		}, "session-1", cwd);
		const filtered = withheld[0] as { isError?: boolean; content?: Array<{ text?: string }> };
		assert.equal(filtered.isError, true);
		assert.match(filtered.content?.[0]?.text ?? "", /withheld/u);
	} finally {
		await fs.rm(cwd, { recursive: true, force: true });
		await fs.rm(outside, { recursive: true, force: true });
	}
});

test("withholds grep and glob results that mention a denied path", async () => {
	assert.equal(resultMentionsDeniedPath("read", [".env:1: SECRET=x"]), false);
	assert.equal(resultMentionsDeniedPath("grep", ["src/a.ts:10: process.env"]), false);
	assert.equal(resultMentionsDeniedPath("grep", [".env:1: SECRET=x"]), true);
	assert.equal(resultMentionsDeniedPath("grep", [".git/config:1: url = https://user:fake@example.com"]), true);
	assert.equal(resultMentionsDeniedPath("grep", [".cache/secret.txt:1: CACHE=x"]), true);
	assert.equal(resultMentionsDeniedPath("grep", ["private fixture.pem:1: ordinary synthetic fixture"]), true);
	assert.equal(resultMentionsDeniedPath("grep", ["# private fixture.pem\n*1|ordinary synthetic fixture"]), true);
	assert.equal(resultMentionsDeniedPath("grep", ["Search results truncated"], { files: ["normal file.txt", "private fixture.pem"] }), true);
	assert.equal(resultMentionsDeniedPath("grep", ["Search results truncated"], { fileMatches: [{ path: "private fixture.pem", count: 1 }] }), true);
	assert.equal(resultMentionsDeniedPath("glob", ["Search results truncated"], { files: ["private fixture.pem"] }), true);
	assert.equal(resultMentionsDeniedPath("grep", ["# normal file.txt\n*1|ordinary synthetic fixture"], { files: ["normal file.txt"] }), false);
	assert.equal(resultMentionsDeniedPath("glob", ["src/index.ts", "certs/server.key"]), true);
	assert.equal(resultMentionsDeniedPath("glob", [".git/config"]), true);
	assert.equal(resultMentionsDeniedPath("glob", [".cache/secret.txt"]), true);
	assert.deepEqual(stripDeniedReadEntries([".\n  - .cache/  0B\n  - .git/\n  - README.md"]), [".\n  - README.md"]);
	assert.equal(stripDeniedReadEntries([".\n  - README.md"]), undefined);
	assert.deepEqual(stripDeniedReadEntries([".\n  - .cache/ just now\n    - ordinary.txt 12B just now\n  - private fixture.pem 26B just now\n  - normal file.txt 26B just now"]), [".\n  - normal file.txt 26B just now"]);

	const { pi, state } = fakePi(["read", "bash"]);
	genieExtension(pi);
	await runCommand(state, "");
	const result = await emit(state, "tool_result", {
		type: "tool_result",
		toolName: "grep",
		input: {},
		content: [{ type: "text", text: ".env:3: API_KEY=fake\n" }],
		isError: false,
	});
	const filtered = result[0] as { isError?: boolean; content?: Array<{ text?: string }> };
	assert.equal(filtered.isError, true);
	assert.match(filtered.content?.[0]?.text ?? "", /withheld/u);
});

test("preserves an ordinary file's prose when it mentions a denied path", async () => {
	const { pi, state } = fakePi(["read", "bash"]);
	genieExtension(pi);
	await runCommand(state, "");
	const content = [{ type: "text", text: "# Files deliberately ignored\n- .env\n" }];
	const result = await emit(state, "tool_result", {
		type: "tool_result", toolName: "read", input: { path: "README.md" }, content,
		details: { fileSize: 52, totalLines: 2 }, isError: false,
	});
	assert.equal(result[0], undefined);
});
