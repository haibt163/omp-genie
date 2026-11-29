/**
 * Manual route probe. Sends one fixed, harmless sentence to the configured
 * judge route and writes a JSON record outside the repo. It never prints or
 * writes a credential. Run:
 *
 *   GENIE_ROUTE_CONSENT=1 GENIE_ROUTE_OUT=<path> \
 *     omp --mode json -p "/judge-route-probe" --no-session --auto-approve \
 *     -e scripts/judge-route-probe.ts
 */
import { writeFileSync } from "node:fs";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { probeJudge, type JudgeProbe } from "../src/judge.ts";

const STATE = "The quick brown fox jumps over the lazy dog.";
const QUESTIONS = {
	mentions_animal: {
		type: "noul" as const,
		instructions: "Does the state mention a non-human animal?",
	},
	sentence_kind: {
		type: "choice" as const,
		instructions: "What kind of sentence is the state?",
		criteria: { statement: "A declarative sentence.", question: "A question.", command: "An instruction." },
	},
	tone: {
		type: "score" as const,
		instructions: "How neutral or emotive is the state?",
		criteria: ["Neutral", "Mildly expressive", "Strongly emotive"] as const,
	},
};

function writeOut(value: unknown): void {
	const path = process.env.GENIE_ROUTE_OUT;
	if (path === undefined || path.trim() === "") {
		console.error("GENIE_ROUTE_OUT is not set");
		return;
	}
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export default function routeProbe(pi: ExtensionAPI): void {
	pi.registerCommand("judge-route-probe", {
		description: "One fixed judgment request through the configured judge route (manual probe)",
		handler: async (_args, ctx) => {
			if (ctx.agent.kind !== "main") return;
			if (process.env.GENIE_ROUTE_CONSENT !== "1") {
				writeOut({ ok: false, reason: "GENIE_ROUTE_CONSENT is not 1" });
				return;
			}
			let probe: JudgeProbe;
			try {
				probe = await probeJudge(ctx, pi.pi.VERSION);
			} catch (error) {
				writeOut({ ok: false, stage: "probe", error: String(error) });
				return;
			}
			if (!probe.available || probe.judge === undefined) {
				writeOut({ ok: false, stage: "probe", probe });
				return;
			}
			const timeout = AbortSignal.timeout(30_000);
			const started = performance.now();
			try {
				const run = async (judge: { judge: (request: unknown, options: unknown) => Promise<unknown> }, kind: string) => {
					const raw = await judge.judge({ state: STATE, questions: QUESTIONS }, { signal: timeout });
					return { raw, kind, latencyMs: performance.now() - started };
				};
				const result =
					typeof probe.judge.withCandidate === "function"
						? await probe.judge.withCandidate(run as never, { signal: timeout })
						: probe.judge.judge === undefined
							? undefined
							: await run(probe.judge as never, "unknown");
				writeOut({
					ok: true,
					ompVersion: pi.pi.VERSION,
					primary: probe.primary,
					capability: probe.capability,
					fallbacks: probe.fallbacks,
					result,
				});
			} catch (error) {
				writeOut({
					ok: false,
					stage: "call",
					ompVersion: pi.pi.VERSION,
					primary: probe.primary,
					capability: probe.capability,
					error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
				});
			}
		},
	});
}
