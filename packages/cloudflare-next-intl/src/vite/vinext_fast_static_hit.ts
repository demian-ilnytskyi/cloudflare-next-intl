import type { Plugin } from "vite";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { VINEXT_PAGE_FRAME_MAGIC, VINEXT_WARMUP_FLAG } from "./vinext_warmup_runtime.js";

export const VINEXT_FAST_STATIC_HIT_PLUGIN = "cfni:vinext-fast-static-hit";

const MARKER = "__cfniFastStaticHit";

export interface VinextFastStaticHitPluginApi {
    /** True when every vinext file was recognised, so the patch is being applied. */
    isActive(): boolean;
}

export type VinextFastStaticHitTargetName = "kvDataAdapter" | "pageCache" | "rscHandler";

interface Target {
    packageName: string;
    file: string;
    /** The vinext logic the patch depends on or repeats. */
    logic: (code: string) => (string | null)[];
    /** Hashes of that logic in the verified versions: vinext 1.3.0 with @vinext/cloudflare 1.2.0. */
    verified: string[];
    edits: [RegExp, string][];
}

function sliceBlock(code: string, start: string, end: string): string | null {
    const from = code.indexOf(start);
    const to = from === -1 ? -1 : code.indexOf(end, from);
    return to === -1 ? null : code.slice(from, to);
}

const KV_HELPERS = `const PAGE_FRAME_MAGIC = ${VINEXT_PAGE_FRAME_MAGIC};
function encodePageFrame(entry, data) {
	if (data?.kind !== "APP_PAGE") return null;
	const hasHtml = typeof data.html === "string" && data.html.length > 0;
	if (hasHtml === Boolean(data.rscData)) return null;
	const field = hasHtml ? "html" : "rscData";
	const body = hasHtml ? new TextEncoder().encode(data.html) : new Uint8Array(data.rscData);
	const value = { ...data };
	delete value[field];
	const head = new TextEncoder().encode(JSON.stringify({ field, entry: { ...entry, value } }));
	const frame = new Uint8Array(8 + head.byteLength + body.byteLength);
	const view = new DataView(frame.buffer);
	view.setUint32(0, PAGE_FRAME_MAGIC);
	view.setUint32(4, head.byteLength);
	frame.set(head, 8);
	frame.set(body, 8 + head.byteLength);
	return frame.buffer;
}
function readPageFrame(buffer) {
	if (buffer.byteLength < 8) return null;
	const view = new DataView(buffer);
	if (view.getUint32(0) !== PAGE_FRAME_MAGIC) return null;
	const bodyStart = 8 + view.getUint32(4);
	if (bodyStart > buffer.byteLength) return null;
	try {
		const { field, entry } = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, bodyStart - 8)));
		return { field, entry, body: new Uint8Array(buffer, bodyStart) };
	} catch {
		return null;
	}
}
function decodeStoredEntry(buffer) {
	const framed = readPageFrame(buffer);
	if (!framed) return new TextDecoder().decode(buffer);
	const { field, entry, body } = framed;
	entry.value[field] = field === "html" ? new TextDecoder().decode(body) : body.slice().buffer;
	return entry;
}
const VALID_KINDS = `;

const KV_FAST_HIT_METHOD = `
	async ${MARKER}(key) {
		const buffer = await this.kv.get(this._entryKey(key), { ...this._entryReadOptions, type: "arrayBuffer" });
		if (!buffer) return null;
		const framed = readPageFrame(buffer);
		if (!framed) return null;
		let entry;
		try {
			entry = validateCacheEntry(framed.entry);
		} catch {
			return null;
		}
		if (!entry?.value || entry.value.kind !== "APP_PAGE" || !entry.cacheControl) return null;
		const now = Date.now();
		if (typeof entry.expireAt === "number" && now > entry.expireAt) return null;
		if (entry.revalidateAt !== null && now > entry.revalidateAt) return null;
		const tags = validUniqueTags(entry.tags);
		if (this._hasRevalidatedTag(tags, entry.lastModified, true)) return null;
		const tagCache = this._tagCache;
		await this._primeTagCache(tags);
		if (tagCache !== this._tagCache || this._hasRevalidatedTag(tags, entry.lastModified)) return null;
		return {
			body: framed.body,
			field: framed.field,
			value: entry.value,
			cacheControl: entry.cacheControl
		};
	}
	async get(key, _ctx) {`;

const PAGE_CACHE_RESPONSE = `function build${MARKER}Response(hit, { hasRequestSearchParams, ...options }) {
	if (hasRequestSearchParams && hit.value.prerendered !== true && !hasQueryInvariantRenderProof(hit.value.renderObservation)) return null;
	const response = buildAppPageCachedResponse({ ...hit.value, [hit.field]: hit.field === "html" ? " " : hit.body }, {
		cacheState: "HIT",
		cacheControl: hit.cacheControl,
		expireSeconds: hit.cacheControl.expire,
		isEdgeRuntime: false,
		revalidateSeconds: hit.cacheControl.revalidate,
		...options
	});
	if (!response) return null;
	const result = __cfniBufferedResponse.markFullyBufferedBody(new Response(hit.body, { status: response.status, headers: response.headers }));
	markFrameworkLinkHeaders(result.headers, hit.value.headers?.link);
	return result;
}
async function serveAppPageCachedHtml(`;

const HANDLER_READ = `async function read${MARKER}(input) {
	const [{ getDataCacheHandler }, { appIsrHtmlKey, appIsrRscKey }] = await Promise.all([import("../shims/cache-handler.js"), import("./isr-cache.js")]);
	if (!(getCdnCacheAdapter() instanceof DefaultCdnCacheAdapter)) return null;
	const handler = getDataCacheHandler();
	if (typeof handler.${MARKER} !== "function") return null;
	const hit = await handler.${MARKER}(input.isRscRequest ? appIsrRscKey(input.cachePathname, null) : appIsrHtmlKey(input.cachePathname));
	if (!hit || hit.field !== (input.isRscRequest ? "rscData" : "html")) return null;
	const { build${MARKER}Response } = await import("./app-page-cache.js");
	return build${MARKER}Response(hit, {
		hasRequestSearchParams: input.hasRequestSearchParams,
		isRscRequest: input.isRscRequest,
		middlewareHeaders: input.middlewareHeaders,
		middlewareStatus: null,
		params: input.isRscRequest ? input.params : void 0,
		renderedPathAndSearch: input.renderedPathAndSearch
	});
}
async function handleAppRscRequest(`;

const HANDLER_FAST_HIT = `	try {
		if (process.env.NODE_ENV === "production" && request.method === "GET" && !dispatchResponseStage && !options.renderResponseStageLocally && !options.createPprFallbackShells && !isInterceptionMatch && !hasRawInterceptionContext && interceptionIdHeader === null && mountedSlotsHeader === null && !bypassInterceptionContextCache && !isAppRouteHandlerRoute(route) && !scriptNonce && !responseStageProbeMode && !isOnDemandRevalidate && middlewareContext.status === null && progressiveActionFormState === null && !isServerActionRequest && !request.headers.has("Next-Router-Segment-Prefetch") && !request.headers.has("X-Vinext-Cacheability-Probe") && (!isRscRequest || renderMode === "navigation" && Object.keys(route.slots ?? {}).length === 0) && process.env.VINEXT_PRERENDER !== "1" && !isDraftModeRequest(request, options.draftModeSecret)) {
			const fastResponse = await read${MARKER}({
				cachePathname,
				hasRequestSearchParams: getResolvedSearchParams().size > 0,
				isRscRequest,
				middlewareHeaders: middlewareContext.headers,
				params,
				renderedPathAndSearch: resolvedUrl
			});
			if (fastResponse) {
				options.clearRequestContext();
				return fastResponse;
			}
		}
	} catch (error) {
		console.error("[cloudflare-next-intl] vinext fast static hit failed, using the normal path:", error);
	}
	if (globalThis.${VINEXT_WARMUP_FLAG}) return new Response(null, { status: 204 });
	if (options.ensureRouteLoaded) await traceFindPageComponents(`;

const TARGETS: Record<VinextFastStaticHitTargetName, Target> = {
    kvDataAdapter: {
        packageName: "@vinext/cloudflare",
        file: "dist/cache/kv-data-adapter.runtime.js",
        logic: (code) => [code],
        verified: ["062fb4f8a7ea9dd3"],
        edits: [
            [/const entryRead = this\._entryReadOptions \? this\.kv\.get\(kvKey, this\._entryReadOptions\) : this\.kv\.get\(kvKey\);/, 'const entryRead = this.kv.get(kvKey, { ...this._entryReadOptions, type: "arrayBuffer" }).then((buffer) => buffer ? decodeStoredEntry(buffer) : null);'],
            [/\n\tasync get\(key, _ctx\) \{/, KV_FAST_HIT_METHOD],
            [/return this\._put\(this\._entryKey\(key\), JSON\.stringify\(entry\), \{/, "return this._put(this._entryKey(key), encodePageFrame(entry, data) ?? JSON.stringify(entry), {"],
            [/const VALID_KINDS = /, KV_HELPERS],
            [/parsed = JSON\.parse\(raw\);/, 'parsed = typeof raw === "string" ? JSON.parse(raw) : raw;'],
        ],
    },
    pageCache: {
        packageName: "vinext",
        file: "dist/server/app-page-cache.js",
        logic: (code) => [
            sliceBlock(code, "function buildAppPageCachedResponse(", "\n}\n"),
            sliceBlock(code, "async function serveAppPageCachedHtml(", "\n}\n"),
            sliceBlock(code, "async function readAppPageCacheResponse(", "\n}\n"),
        ],
        verified: ["9fb194a2b6a32090"],
        edits: [
            [/import \{ hasQueryInvariantRenderProof \} from "\.\/cache-proof\.js";/, 'import { hasQueryInvariantRenderProof } from "./cache-proof.js";'],
            [/import \{ markFrameworkLinkHeaders \} from "\.\/app-response-header-provenance\.js";/, 'import { markFrameworkLinkHeaders } from "./app-response-header-provenance.js";\nimport * as __cfniBufferedResponse from "./fully-buffered-response.js";'],
            [/async function serveAppPageCachedHtml\(/, PAGE_CACHE_RESPONSE],
            [/export \{ /, `export { build${MARKER}Response, `],
        ],
    },
    rscHandler: {
        packageName: "vinext",
        file: "dist/server/app-rsc-handler.js",
        logic: (code) => [
            sliceBlock(code, "async function handleAppRscRequest(", "\n}\n"),
        ],
        verified: ["4c5ca8299a33d9b2"],
        edits: [
            [/\tif \(options\.ensureRouteLoaded\) await traceFindPageComponents\(/, HANDLER_FAST_HIT],
            [/async function handleAppRscRequest\(/, HANDLER_READ],
            [/import \{ getCdnCacheAdapter \} from "\.\.\/shims\/cdn-cache\.js";/, 'import { DefaultCdnCacheAdapter, getCdnCacheAdapter } from "../shims/cdn-cache.js";'],
        ],
    },
};

const TARGET_NAMES = Object.keys(TARGETS) as VinextFastStaticHitTargetName[];

export function vinextFastStaticHitFingerprint(code: string, name: VinextFastStaticHitTargetName): string | null {
    const logic = TARGETS[name].logic(code);
    if (logic.includes(null)) return null;
    return createHash("sha256").update(logic.join("\n").replace(/\s+/g, "")).digest("hex").slice(0, 16);
}

/**
 * Returns `null` when the file is not one of the verified vinext versions. The
 * patch repeats some of vinext's cache checks, so matching text is not enough:
 * a release that adds a check would leave the fast path without it.
 */
export function patchVinextFastStaticHit(code: string, name: VinextFastStaticHitTargetName): string | null {
    if (code.includes(MARKER)) return code;
    const { verified, edits } = TARGETS[name];
    const fingerprint = vinextFastStaticHitFingerprint(code, name);
    if (fingerprint === null || !verified.includes(fingerprint)) return null;
    let result = code;
    for (const [pattern, replacement] of edits) {
        if (result.split(pattern).length !== 2) return null;
        result = result.replace(pattern, () => replacement);
    }
    return result;
}

export function resolveVinextFastStaticHitFile(root: string, name: VinextFastStaticHitTargetName): string | null {
    const { packageName, file } = TARGETS[name];
    let directory = resolve(root);
    for (;;) {
        const candidate = resolve(directory, "node_modules", packageName, file);
        if (existsSync(candidate)) return candidate;
        const parent = dirname(directory);
        if (parent === directory) return null;
        directory = parent;
    }
}

/** Why the patch cannot be applied, or `null` when all three files are supported. */
export function findVinextFastStaticHitProblem(root: string): string | null {
    for (const name of TARGET_NAMES) {
        const filePath = resolveVinextFastStaticHitFile(root, name);
        if (filePath === null) return `${TARGETS[name].packageName}/${TARGETS[name].file} was not found`;
        if (patchVinextFastStaticHit(readFileSync(filePath, "utf8"), name) === null) {
            return `${filePath} differs from the vinext versions this fix was verified with`;
        }
    }
    return null;
}

function findTargetName(id: string): VinextFastStaticHitTargetName | undefined {
    const cleanId = id.split("?")[0].replace(/\\/g, "/");
    return TARGET_NAMES.find((name) => cleanId.endsWith(`/${TARGETS[name].packageName}/${TARGETS[name].file}`));
}

/**
 * Serves a cached static page straight from KV, before vinext loads the page's
 * modules. Middleware still runs first. Only the build output is patched, never
 * `node_modules`, so turning the option off restores vinext completely.
 */
export function vinextFastStaticHitPlugin(): Plugin {
    let active = false;
    const api: VinextFastStaticHitPluginApi = { isActive: () => active };

    return {
        name: VINEXT_FAST_STATIC_HIT_PLUGIN,
        enforce: "pre",
        apply: "build",
        api,
        configResolved(config) {
            const problem = findVinextFastStaticHitProblem(config.root);
            active = problem === null;
            if (problem !== null) {
                console.warn(`${VINEXT_FAST_STATIC_HIT_PLUGIN}: ${problem} — the fast static hit was NOT applied, vinext runs unpatched.`);
            }
        },
        transform(code, id) {
            const name = active ? findTargetName(id) : undefined;
            if (!name) return;
            const patched = patchVinextFastStaticHit(code, name);
            if (patched === null) {
                console.warn(`${VINEXT_FAST_STATIC_HIT_PLUGIN}: another plugin changed ${id} — that file was left unpatched.`);
                return;
            }
            return { code: patched, map: null };
        },
    };
}
