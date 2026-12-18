import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { isRecord } from "./guards.ts";
import { probeJevShapes } from "./jev.ts";

type HostModel = Parameters<ExtensionContext["models"]["family"]>[0];

export interface JudgeModelInfo {
	provider: string;
	id: string;
	requestModelId?: string;
	api: string;
	baseUrl: string;
}

interface RawJudgmentResult {
	api?: unknown;
	provider?: unknown;
	model?: unknown;
	answers?: unknown;
	usage?: unknown;
}

interface CandidateJudge {
	judge(
		request: { state: unknown; questions: Record<string, unknown> },
		options?: { signal?: AbortSignal },
	): Promise<RawJudgmentResult>;
}

interface JudgeHandle {
	primaryModel?: () => unknown;
	withCandidate?: <T>(
		run: (judge: CandidateJudge, kind: string) => Promise<T>,
		options?: { signal?: AbortSignal },
	) => Promise<T>;
	judge?: (
		request: { state: unknown; questions: Record<string, unknown> },
		options?: { signal?: AbortSignal },
	) => Promise<RawJudgmentResult>;
}

interface JudgeModule {
	resolveJudge?: (deps: {
		settings: unknown;
		registry: unknown;
		sessionModel?: unknown;
		sessionId?: string;
		purpose: string;
	}) => JudgeHandle;
}

export interface JudgeCapability {
	imported: boolean;
	resolveJudge: boolean;
	settings: boolean;
	judgeResolved: boolean;
	methods: boolean;
	primaryModel: boolean;
	adapterShapes: boolean;
}

export interface JudgeProbe {
	available: boolean;
	reason?: string;
	primary?: JudgeModelInfo;
	judge?: JudgeHandle;
	untestedVersion?: boolean;
	versionWarning?: string;
	fallbacks?: JudgeModelInfo[];
	fallbackSource?: string;
	capability?: JudgeCapability;
}

export const JUDGE_TIMEOUT_MS = 30_000;

/**
 * The only OMP release this adapter has been exercised against. A different
 * version is allowed through the same capability checks, but the consent
 * dialog and report must say it is untested.
 */
export const TESTED_OMP_VERSION = "19.2.1";

export function isTestedJudgeVersion(version: string): boolean {
	return version.trim() === TESTED_OMP_VERSION;
}

export const FALLBACK_SOURCE =
	"OMP's judge model-role chain: modelRoles.judge, then retry.fallbackChains.judge or OMP role defaults; the active session model can be appended when the chain has no native judge candidate";

export function endpointHost(baseUrl: string): string | undefined {
	try {
		const url = new URL(baseUrl);
		if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
		return url.host.length > 0 ? url.host : undefined;
	} catch {
		return undefined;
	}
}

export function judgeDestination(primary: JudgeModelInfo): string {
	const host = endpointHost(primary.baseUrl);
	return `${primary.provider}/${primary.id} (${primary.api})${host === undefined ? "" : ` at ${host}`}`;
}

function modelInfo(model: unknown): JudgeModelInfo | undefined {
	if (!isRecord(model)) return undefined;
	const provider = model.provider;
	const id = model.id;
	const api = model.api;
	const baseUrl = model.baseUrl;
	if (
		typeof provider !== "string" ||
		typeof id !== "string" ||
		typeof api !== "string" ||
		typeof baseUrl !== "string"
	) {
		return undefined;
	}
	return {
		provider, id, api, baseUrl,
		...(typeof model.requestModelId === "string" ? { requestModelId: model.requestModelId } : {}),
	};
}

function modelFamilyRelation(ctx: ExtensionContext, model: HostModel): "same" | "different" | "unknown" {
	if (ctx.model === undefined) return "unknown";
	try {
		const mainFamily = ctx.models.family(ctx.model);
		const judgeFamily = ctx.models.family(model);
		if (typeof mainFamily !== "string" || mainFamily.length === 0 ||
			typeof judgeFamily !== "string" || judgeFamily.length === 0) return "unknown";
		return mainFamily === judgeFamily ? "same" : "different";
	} catch {
		return "unknown";
	}
}

export function judgeIndependenceFailure(
	ctx: ExtensionContext,
	probe: JudgeProbe,
	actual: { provider: string; model: string; api: string },
): string | undefined {
	const unknownReason = "the judge model family is unavailable; independence could not be established";
	const main = ctx.model;
	if (main === undefined) return unknownReason;
	if (actual.provider === main.provider && (actual.model === main.id || actual.model === main.requestModelId)) {
		return "the judge answered with the active model; it is not independent";
	}
	const matches = (model: Pick<JudgeModelInfo, "provider" | "id" | "requestModelId" | "api">) =>
		model.provider === actual.provider && model.api === actual.api &&
		(model.id === actual.model || model.requestModelId === actual.model);
	let candidates: HostModel[] = [];
	try {
		candidates = ctx.models.list().filter(matches);
	} catch {
		// The already-verified primary is still usable when the model list is unavailable.
	}
	if (candidates.length > 0) {
		const relations = candidates.map(model => modelFamilyRelation(ctx, model));
		if (relations.includes("same")) return "the judge answered with the active model family; it is not independent";
		return relations.includes("unknown") ? unknownReason : undefined;
	}
	return probe.primary !== undefined && matches(probe.primary) ? undefined : unknownReason;
}

function shapeProbePasses(): boolean {
	return probeJevShapes();
}

async function enumerateJudgeFallbacks(
	ctx: ExtensionContext,
	settings: unknown,
): Promise<{ models: JudgeModelInfo[]; source: string }> {
	try {
		// These are internal subpaths used only for a user-facing fallback list. A build without
		// them must keep the judge working and fall back to the textual route description.
		const resolver = await import("@oh-my-pi/pi-coding-agent/config/model-resolver");
		const roles = await import("@oh-my-pi/pi-coding-agent/config/model-roles");
		if (typeof resolver.resolveRoleChain !== "function" || typeof roles.roleCandidatePool !== "function") {
			return { models: [], source: FALLBACK_SOURCE };
		}
		const pool = roles.roleCandidatePool("judge", settings as never, ctx.modelRegistry as never);
		const chain = resolver.resolveRoleChain("judge", settings as never, pool);
		const models: JudgeModelInfo[] = [];
		for (const candidate of chain) {
			const info = modelInfo(candidate.model);
			if (info !== undefined) models.push(info);
		}
		return { models, source: FALLBACK_SOURCE };
	} catch {
		return { models: [], source: FALLBACK_SOURCE };
	}
}

export async function probeJudge(ctx: ExtensionContext, version: string): Promise<JudgeProbe> {
	const untestedVersion = !isTestedJudgeVersion(version);
	const versionWarning = untestedVersion
		? `UNTESTED OMP VERSION ${version}; the judge adapter is validated only on ${TESTED_OMP_VERSION}`
		: undefined;
	const capability: JudgeCapability = {
		imported: false,
		resolveJudge: false,
		settings: false,
		judgeResolved: false,
		methods: false,
		primaryModel: false,
		adapterShapes: false,
	};
	const unavailable = (reason: string): JudgeProbe => ({
		available: false,
		reason,
		capability,
		...(untestedVersion ? { untestedVersion, versionWarning } : {}),
	});
	let module: JudgeModule;
	try {
		// Static import cannot work here: `./judgment` is an internal OMP package export that may not
		// exist or may change shape in a different OMP build, and a static import failure would stop
		// the whole extension from loading before its degraded path can run.
		module = (await import("@oh-my-pi/pi-coding-agent/judgment")) as unknown as JudgeModule;
		capability.imported = true;
	} catch {
		return unavailable("independent judge module is unavailable in this OMP build");
	}
	if (typeof module.resolveJudge !== "function") {
		return unavailable("independent judge API shape is incompatible");
	}
	capability.resolveJudge = true;
	let settings: unknown;
	try {
		settings = ctx.modelRegistry.mirrorInputs().settings;
	} catch {
		return unavailable("session settings are unavailable to the judge adapter");
	}
	if (settings === undefined || settings === null) {
		return unavailable("session settings are unavailable to the judge adapter");
	}
	capability.settings = true;
	let judge: JudgeHandle;
	try {
		judge = module.resolveJudge({
			settings,
			registry: ctx.modelRegistry,
			sessionModel: ctx.model,
			sessionId: ctx.sessionManager.getSessionId(),
			purpose: "genie",
		});
	} catch {
		return unavailable("judge role could not be resolved");
	}
	capability.judgeResolved = true;
	if (typeof judge.withCandidate !== "function" && typeof judge.judge !== "function") {
		return unavailable("judge API shape is incompatible");
	}
	capability.methods = true;
	if (typeof judge.primaryModel !== "function") {
		return unavailable("judge API shape is incompatible");
	}
	let primary: JudgeModelInfo | undefined;
	let primaryModel: unknown;
	try {
		primaryModel = judge.primaryModel();
		primary = modelInfo(primaryModel);
	} catch {
		return unavailable("judge route could not report its primary model");
	}
	if (primary === undefined) {
		return unavailable("no judge model is available for the configured route");
	}
	capability.primaryModel = true;
	capability.adapterShapes = shapeProbePasses();
	if (!capability.adapterShapes) {
		return unavailable("judge question/answer shapes are incompatible with this adapter");
	}
	const relation = modelFamilyRelation(ctx, primaryModel as HostModel);
	if (ctx.model !== undefined && relation !== "different") {
		return {
			available: false,
			reason: relation === "same"
				? "judge resolves to the active model family; it is not independent"
				: "the judge model family is unavailable; independence could not be established",
			capability,
			...(untestedVersion ? { untestedVersion, versionWarning } : {}),
		};
	}
	const fallbacks = await enumerateJudgeFallbacks(ctx, settings);
	return {
		available: true,
		primary,
		judge,
		capability,
		fallbacks: fallbacks.models,
		fallbackSource: fallbacks.source,
		...(untestedVersion ? { untestedVersion, versionWarning } : {}),
	};
}





















export function describeJudgeFailure(error: unknown): string {
	const name = error instanceof Error ? error.name : "";
	if (name === "AbortError" || name === "TimeoutError") return "judge request timed out or was aborted";
	const message = error instanceof Error ? error.message : "";
	if (message === "incomplete_judgment" || message.includes("incomplete")) return "judge returned incomplete answers";
	if (message === "unattributed_judgment") return "judge result did not identify its provider, model, and API";
	if (message.includes("no judge model")) return "no judge model available";
	if (message.includes("no API key")) return "judge credentials unavailable";
	if (message.includes("every judge candidate failed")) return "every judge candidate failed";
	return "independent judge request failed";
}
