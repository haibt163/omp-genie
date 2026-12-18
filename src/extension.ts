import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@oh-my-pi/pi-coding-agent";
import type { StoredReport } from "./types.ts";
import { isRecord } from "./guards.ts";
import { sanitizeText } from "./sanitize.ts";
import { rankCandidates } from "./tool.ts";
import { runDoctor } from "./doctor.ts";
import {
	GENIE_TOOL,
	STATIC_TOOL_ALLOWLIST,
	activeToolsForMode,
	deniedToolInputReasonResolved,
	isHostSpecialTool,
	isStaticTool,
	parseGenieArgs,
	resultMentionsDeniedPath,
	stripDeniedReadEntries,
	unexpectedActiveTools,
} from "./safety.ts";

interface ActiveRun {
	snapshot: string[];
	strict: boolean;
}

/** Exact A+ prompt from docs/evals-v4-plan.md; keep it verbatim. */
export const CITATION_PROMPT =
	"Review this project and recommend the three most valuable next steps. For each recommendation, cite the file and line range that supports it.";

function parseCommandArgs(args: string): { strict: boolean; rest: string } {
	const tokens = args.trim().split(/\s+/u).filter(Boolean);
	const strict = tokens.some(token => token.toLowerCase() === "--strict");
	return { strict, rest: tokens.filter(token => token.toLowerCase() !== "--strict").join(" ") };
}

function loadPrompt(focus: string): string {
	const promptDir = new URL("../prompts/", import.meta.url);
	const genie = readFileSync(fileURLToPath(new URL("genie.md", promptDir)), "utf8");
	const rubric = readFileSync(fileURLToPath(new URL("rubric.md", promptDir)), "utf8");
	return `${genie}\n\n---\n\n${rubric}`.replaceAll("{{FOCUS}}", focus).replaceAll("{{MODE}}", "static-only");
}

function errorText(error: unknown): string {
	return sanitizeText(error instanceof Error ? error.message : String(error)).text;
}

export default function genieExtension(pi: ExtensionAPI): void {
	pi.setLabel("OMP Genie");
	const z = pi.zod;
	const lastBySession = new Map<string, StoredReport>();
	const activeRuns = new Map<string, ActiveRun>();

	const restoreTools = async (snapshot: readonly string[]): Promise<boolean> => {
		try {
			await pi.setActiveTools([...snapshot]);
			const active = new Set(pi.getActiveTools());
			return active.size === snapshot.length && snapshot.every(name => active.has(name));
		} catch {
			return false;
		}
	};

	const failClosed = async (
		ctx: ExtensionCommandContext,
		sessionId: string,
		reason: string,
	): Promise<void> => {
		ctx.ui.notify(`OMP Genie did not start: ${reason}`, "error");
		if (!(await restoreRun(sessionId))) notifyRestoreFailure(ctx);
	};
	const notifyRestoreFailure = (ctx: ExtensionContext): void => {
		ctx.ui.notify(
			"OMP Genie could not restore the previous active tools. Restart the session or set them explicitly.",
			"warning",
		);
	};
	const restoreRun = async (sessionId: string): Promise<boolean> => {
		const run = activeRuns.get(sessionId);
		if (run === undefined) return true;
		if (!(await restoreTools(run.snapshot))) return false;
		activeRuns.delete(sessionId);
		return true;
	};

	const evidenceSchema = z.object({
		kind: z.string(),
		path: z.string().optional(),
		startLine: z.number().optional(),
		endLine: z.number().optional(),
		quote: z.string().optional(),
		note: z.string().optional(),
	});

	const candidateSchema = z.object({
		id: z.string().optional(),
		title: z.string(),
		lens: z.string(),
		observed: z.string(),
		evidence: z.array(evidenceSchema),
		whyItMatters: z.string(),
		verifyOrDo: z.string(),
		nextPrompt: z.string(),
		impact: z.number(),
		alignment: z.number(),
		feasibility: z.number(),
		confidence: z.number(),
		evidenceStatus: z.string(),
		genericRisk: z.number(),
		ownerDecision: z
			.object({
				question: z.string(),
				options: z.array(z.string()),
			})
			.optional(),
		whatWouldChangeRanking: z.string(),
	});

	pi.registerTool({
		name: GENIE_TOOL,
		label: "Genie Rank",
		description:
			"Validate, locally check citations, triage with TypeSafe Jev, and rank up to 25 raw observations. Call exactly once with the project goals, all nine lens results, and 0-25 evidence-backed observations. Returns the top-three report and exact next prompts.",
		parameters: z.object({
			projectGoals: z.string(),
			focus: z.string(),
			assumptions: z.string(),
			lenses: z.array(
				z.object({
					lens: z.string(),
					status: z.string(),
					note: z.string().optional(),
				}),
			),
			observations: z.array(candidateSchema).max(25),
		}),
		approval: "read",
		defaultInactive: true,
		loadMode: "essential",
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			try {
				const sessionId = ctx.sessionManager.getSessionId();
				const typed = params as {
					projectGoals: string;
					focus: string;
					assumptions: string;
					lenses: unknown[];
					observations: unknown[];
				};
				const result = await rankCandidates(
					{
						projectGoals: typed.projectGoals,
						focus: typed.focus,
						assumptions: typed.assumptions,
						lenses: typed.lenses,
						candidates: typed.observations,
					},
					ctx,
					signal,
					{ version: pi.pi.VERSION },
				);
				if (result.stored !== undefined) {
					lastBySession.set(sessionId, result.stored);
				}
				if (result.ok) {
					try {
						pi.sendMessage({
							customType: "genie-report",
							content: result.report,
							display: true,
							attribution: "agent",
							excludeFromContext: true,
						});
					} catch {
						// The tool result still carries the report if the custom row cannot be queued.
					}
				}
				return {
					content: [{ type: "text", text: result.report }],
					details: result.details,
					...(result.ok ? {} : { isError: true }),
				};
			} catch {
				return {
					content: [
						{
							type: "text",
							text: "OMP Genie failed unexpectedly while ranking. No external request was made after the failure; inspect OMP's extension error log.",
						},
					],
					details: { error: "unexpected_failure" },
					isError: true,
				};
			}
		},
	});

	pi.registerCommand("genie", {
		description:
			"Citation-requiring project review. Use --strict for structured discovery with the opt-in Jev gate.",
		handler: async (args, ctx) => {
			if (ctx.agent.kind !== "main") {
				ctx.ui.notify("OMP Genie runs only in the main session.", "warning");
				return;
			}
			if (args.trim().toLowerCase() === "doctor") {
				await ctx.waitForIdle();
				const result = await runDoctor(ctx, pi.pi.VERSION, undefined);
				try {
					pi.sendMessage({
						customType: "genie-doctor",
						content: result.report,
						display: true,
						attribution: "agent",
						excludeFromContext: true,
					});
				} catch {
					ctx.ui.notify(result.report, result.ok ? "info" : "warning");
				}
				return;
			}
			const { strict, rest } = parseCommandArgs(args);
			const parsed = parseGenieArgs(rest);
			if (!parsed.ok) {
				ctx.ui.notify(parsed.error, "error");
				return;
			}
			await ctx.waitForIdle();
			const sessionId = ctx.sessionManager.getSessionId();
			if (activeRuns.has(sessionId)) {
				ctx.ui.notify("OMP Genie is already running in this session.", "warning");
				return;
			}
			let prompt: string;
			try {
				prompt = strict ? loadPrompt(parsed.value.focus) : CITATION_PROMPT;
			} catch {
				ctx.ui.notify("OMP Genie could not read its prompt files. Reinstall or check the package.", "error");
				return;
			}

			const snapshot = pi.getActiveTools();
			const requested = strict ? activeToolsForMode() : [...STATIC_TOOL_ALLOWLIST];
			activeRuns.set(sessionId, { snapshot, strict });
			try {
				await pi.setActiveTools(requested);
			} catch {
				await failClosed(ctx, sessionId, "OMP could not restrict the active tools.");
				return;
			}
			const active = pi.getActiveTools();
			const missing = requested.filter(name => !active.includes(name));
			if (missing.length > 0) {
				await failClosed(ctx, sessionId, `OMP did not activate required tools: ${missing.join(", ")}.`);
				return;
			}
			if (!strict && active.includes(GENIE_TOOL)) {
				await failClosed(ctx, sessionId, "the ranking tool remained active in citation mode.");
				return;
			}
			const unexpected = unexpectedActiveTools(active);
			if (unexpected.length > 0) {
				await failClosed(
					ctx,
					sessionId,
					`OMP kept execution-capable tools active: ${unexpected.join(", ")}.`,
				);
				return;
			}

			try {
				await pi.sendUserMessage(prompt, { attribution: "agent" });
			} catch (error) {
				if (!(await restoreRun(sessionId))) notifyRestoreFailure(ctx);
				ctx.ui.notify(`OMP Genie could not start: ${errorText(error)}`, "error");
			}
		},
	});

	pi.registerCommand("genie-run", {
		description: "Run one exact prompt from the last strict-mode Genie report (interactive TUI only)",
		handler: async (args, ctx) => {
			if (ctx.agent.kind !== "main") {
				ctx.ui.notify("OMP Genie runs only in the main session.", "warning");
				return;
			}
			if (ctx.mode !== "tui" || !ctx.hasUI) {
				ctx.ui.notify("Pick-to-run requires the interactive TUI. Copy one of the prompts above instead.", "info");
				return;
			}
			await ctx.waitForIdle();
			const stored = lastBySession.get(ctx.sessionManager.getSessionId());
			if (stored === undefined || stored.recommendations.length === 0) {
				ctx.ui.notify("No strict-mode Genie report to run. Use /genie --strict first.", "warning");
				return;
			}
			let selectedIndex: number | undefined;
			const text = args.trim();
			if (text !== "") {
				if (!/^\d+$/u.test(text)) {
					ctx.ui.notify("Use /genie-run with a number from 1 to 3.", "error");
					return;
				}
				selectedIndex = Number.parseInt(text, 10) - 1;
			} else {
				const options = stored.recommendations.map(
					(recommendation, index) => `${index + 1}. ${recommendation.title} — ${recommendation.classification}`,
				);
				const selected = await ctx.ui.select("Run a Genie recommendation", options);
				if (selected === undefined) return;
				const match = /^(\d+)\./u.exec(selected);
				selectedIndex = match?.[1] === undefined ? undefined : Number.parseInt(match[1], 10) - 1;
			}
			const recommendation = selectedIndex === undefined
				? undefined
				: stored.recommendations[selectedIndex];
			if (recommendation === undefined) {
				ctx.ui.notify("That Genie recommendation does not exist.", "error");
				return;
			}
			try {
				await pi.sendUserMessage(recommendation.prompt, { attribution: "agent" });
			} catch (error) {
				ctx.ui.notify(`OMP Genie could not start that prompt: ${errorText(error)}`, "error");
			}
		},
	});

	pi.on("tool_call", async (event, ctx) => {
		const run = activeRuns.get(ctx.sessionManager.getSessionId());
		if (run === undefined) return;
		if (event.toolName === GENIE_TOOL) {
			if (run.strict !== true) {
				return {
					block: true,
					reason: "The Genie ranking tool is available only with /genie --strict.",
				};
			}
			return;
		}
		if (isStaticTool(event.toolName) || isHostSpecialTool(event.toolName)) {
			if (isStaticTool(event.toolName)) {
				const denied = await deniedToolInputReasonResolved(event.toolName, event.input, ctx.cwd);
				if (denied !== undefined) {
					return {
						block: true,
						reason: `OMP Genie blocked this ${event.toolName} call: ${denied}. Search or read a specific non-sensitive file instead.`,
					};
				}
			}
			return;
		}
		return {
			block: true,
			reason:
				"OMP Genie is static-only. Shell, eval, debugger, package managers, subagents, MCP, and extension tools are unavailable during a Genie run.",
		};
	});

	pi.on("tool_result", (event, ctx) => {
		const run = activeRuns.get(ctx.sessionManager.getSessionId());
		if (run === undefined) return;
		const text = event.content
			.filter((part): part is Extract<(typeof event.content)[number], { type: "text" }> => part.type === "text")
			.map(part => part.text);
		if (event.toolName === "read" && (!isRecord(event.details) || event.details.isDirectory === true || Array.isArray(event.details.displayReadTargets))) {
			const stripped = stripDeniedReadEntries(text);
			if (stripped !== undefined) {
				return { content: stripped.map(value => ({ type: "text" as const, text: value })) };
			}
		}
		if (!resultMentionsDeniedPath(event.toolName, text, event.details)) return;
		return {
			content: [
				{
					type: "text" as const,
					text: "OMP Genie withheld this search result because it mentions a credential, secret, or excluded path. Narrow the search to a specific non-sensitive file.",
				},
			],
			details: {},
			isError: true,
		};
	});

	pi.on("agent_end", async (event, ctx) => {
		if (event.willContinue || event.awaitingAsyncWork) return;
		if (!(await restoreRun(ctx.sessionManager.getSessionId()))) notifyRestoreFailure(ctx);
	});

	const restoreBeforeTransition = async (ctx: ExtensionContext): Promise<boolean> => {
		if (!(await restoreRun(ctx.sessionManager.getSessionId()))) {
			ctx.ui.notify("OMP Genie could not restore tools; the session change was cancelled.", "error");
			return false;
		}
		return true;
	};

	pi.on("session_before_switch", async (_event, ctx) => {
		const restored = await restoreBeforeTransition(ctx);
		return restored ? undefined : { cancel: true };
	});

	pi.on("session_before_branch", async (_event, ctx) => {
		const restored = await restoreBeforeTransition(ctx);
		return restored ? undefined : { cancel: true };
	});

	pi.on("session_before_tree", async (_event, ctx) => {
		const restored = await restoreBeforeTransition(ctx);
		return restored ? undefined : { cancel: true };
	});

	pi.on("session_clear", async (_event, ctx) => {
		const sessionId = ctx.sessionManager.getSessionId();
		if (!(await restoreRun(sessionId))) notifyRestoreFailure(ctx);
		lastBySession.delete(sessionId);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		const sessionId = ctx.sessionManager.getSessionId();
		await restoreRun(sessionId);
		activeRuns.delete(sessionId);
		lastBySession.delete(sessionId);
	});

	pi.on("session_switch", () => {
		activeRuns.clear();
		lastBySession.clear();
	});
}
