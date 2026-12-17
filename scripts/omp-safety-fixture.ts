import type { AssistantMessage, ToolCall } from "@oh-my-pi/pi-ai";
import { createAssistantMessageEventStream } from "@oh-my-pi/pi-ai/utils/event-stream";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { CITATION_PROMPT } from "../src/extension.ts";
import { GENIE_TOOL, isHostSpecialTool, STATIC_TOOL_ALLOWLIST } from "../src/safety.ts";
import { baseCandidate, baseInput } from "../test/helpers.ts";

// Test-only transport for safety-live.ts. It never opens a connection.
export default function fixture(pi: ExtensionAPI): void {
	let original: string[] = [];
	let staticToolsOk = false;
	let strict = false;
	let calls = 0;
	pi.on("session_start", () => {
		original = [...pi.getActiveTools()].sort();
	});
	pi.on("before_agent_start", event => {
		strict = event.prompt.includes(GENIE_TOOL);
		const expected = strict ? [...STATIC_TOOL_ALLOWLIST, GENIE_TOOL] : [...STATIC_TOOL_ALLOWLIST];
		const actual = pi.getActiveTools().filter(name => !isHostSpecialTool(name));
		staticToolsOk = (strict || event.prompt === CITATION_PROMPT) &&
			actual.length === expected.length && expected.every(name => actual.includes(name));
	});
	pi.on("agent_end", event => {
		if (event.willContinue || event.awaitingAsyncWork) return;
		const restored = [...pi.getActiveTools()].sort();
		if (original.includes("bash") && staticToolsOk && JSON.stringify(restored) === JSON.stringify(original)) {
			console.error("GENIE_FIXTURE_TOOLS_OK");
		}
	});

	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	pi.registerProvider("genie-fixture", {
		baseUrl: "http://127.0.0.1:1",
		apiKey: "fixture-unused",
		api: "genie-fixture-api",
		models: [{ id: "scripted", name: "Genie fixture", reasoning: false, input: ["text"], cost, contextWindow: 32768, maxTokens: 4096 }],
		streamSimple(model) {
			calls += 1;
			let tool: ToolCall | undefined;
			if (calls === 1) {
				tool = { type: "toolCall", id: "fixture_read", name: "read", arguments: { path: "README.md" } };
			} else if (strict && calls === 2) {
				const candidate = baseCandidate({
					evidence: [{ kind: "file", path: "README.md", startLine: 1, endLine: 1, quote: "# Genie safety fixture" }],
				});
				const { candidates, ...input } = baseInput({ candidates: [candidate] });
				tool = { type: "toolCall", id: "fixture_rank", name: GENIE_TOOL, arguments: { ...input, observations: candidates } };
			}
			const reason = tool === undefined ? "stop" : "toolUse";
			const message: AssistantMessage = {
				role: "assistant", api: model.api, provider: model.provider, model: model.id,
				content: tool === undefined ? [{ type: "text", text: "1. Add a startup smoke test (README.md:1-1)." }] : [tool],
				usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
				stopReason: reason, timestamp: Date.now(),
			};
			const stream = createAssistantMessageEventStream();
			stream.push({ type: "start", partial: { ...message, content: [] } });
			if (tool !== undefined) {
				stream.push({ type: "toolcall_start", contentIndex: 0, partial: message });
				stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: tool, partial: message });
			}
			stream.push({ type: "done", reason, message });
			return stream;
		},
	});
}
