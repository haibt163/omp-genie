import { existsSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * Eval-only consent. The product default in headless mode is to send nothing.
 * The evaluation harness may opt in by setting `GENIE_EVAL_CONSENT=1` and
 * placing a marker at `.cache/genie-consent` in a temporary fixture copy. The
 * marker lives under `.cache`, which the evidence reader already denies, so the
 * main model cannot read it as project evidence. Both conditions are required,
 * and the cwd must be inside the OS temp directory, so a normal project cannot
 * trigger it by accident.
 */
export function evalConsentGranted(cwd: string): boolean {
	if (process.env.GENIE_EVAL_CONSENT !== "1") return false;
	const temp = path.resolve(os.tmpdir());
	const resolved = path.resolve(cwd);
	const relative = path.relative(temp, resolved);
	if (relative === "" || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return false;
	return existsSync(path.join(resolved, ".cache", "genie-consent"));
}
