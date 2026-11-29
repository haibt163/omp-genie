import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import * as fs from "node:fs/promises";
import { rankCandidates } from "../src/tool.ts";

/**
 * Evaluation-only bridge for A+G. Reads the candidates parsed from an A+
 * recommendation set, then calls the existing Genie ranking path unchanged.
 * It adds no questions and no gate thresholds.
 */
export default function evalV4Gate(pi: ExtensionAPI): void {
	pi.registerCommand("genie-gate", {
		description: "Evaluation only: gate parsed A+ recommendations with the existing Jev path",
		handler: async (_args, ctx) => {
			const candidatesPath = process.env.GENIE_V4_CANDIDATES;
			let report: string;
			if (candidatesPath === undefined || candidatesPath.trim() === "") {
				report = "OMP Genie v4 gate: GENIE_V4_CANDIDATES is not set.";
			} else {
				try {
					const raw = JSON.parse(await fs.readFile(candidatesPath, "utf8")) as unknown;
					const result = await rankCandidates(raw, ctx, undefined, { version: pi.pi.VERSION });
					report = result.report;
				} catch (error) {
					report = `OMP Genie v4 gate failed: ${error instanceof Error ? error.message : String(error)}`;
				}
			}
			try {
				pi.sendMessage({
					customType: "genie-report",
					content: report,
					display: true,
					attribution: "agent",
					excludeFromContext: true,
				});
			} catch {
				ctx.ui.notify(report, "error");
			}
			ctx.shutdown();
		},
	});
}
