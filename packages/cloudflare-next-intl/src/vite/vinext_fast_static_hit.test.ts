import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ResolvedConfig } from "vite";
import { createVinextProject, readVinextFixture, VINEXT_FILES, writeProjectFile } from "../test_utils/vinext_fixture.js";
import {
    findVinextFastStaticHitProblem,
    patchVinextFastStaticHit,
    vinextFastStaticHitFingerprint,
    vinextFastStaticHitPlugin,
    type VinextFastStaticHitPluginApi,
    type VinextFastStaticHitTargetName,
} from "./vinext_fast_static_hit.js";

const NAMES = Object.keys(VINEXT_FILES) as VinextFastStaticHitTargetName[];
const source = (name: VinextFastStaticHitTargetName): string => readVinextFixture(VINEXT_FILES[name].split("/").at(-1) ?? "");
const patched = (name: VinextFastStaticHitTargetName): string => patchVinextFastStaticHit(source(name), name) ?? "";

type TransformHook = (code: string, id: string) => { code: string } | undefined;

function configure(root: string): { active: boolean; transform: TransformHook } {
    const plugin = vinextFastStaticHitPlugin();
    (plugin.configResolved as unknown as (config: Partial<ResolvedConfig>) => void)({ root });
    return {
        active: (plugin.api as VinextFastStaticHitPluginApi).isActive(),
        transform: plugin.transform as unknown as TransformHook,
    };
}

describe("vinextFastStaticHit patching", () => {
    let root: string;
    let warn: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        root = createVinextProject();
        warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
        warn.mockRestore();
    });

    it.each(NAMES)("patches %s once", (name) => {
        const code = patched(name);
        expect(code).toContain("__cfniFastStaticHit");
        expect(patchVinextFastStaticHit(code, name)).toBe(code);
    });

    it("patches a file whose line endings and indentation differ from the verified release", () => {
        const name = "pageCache";
        expect(vinextFastStaticHitFingerprint(source(name).replaceAll("\n\t", "\n  "), name)).toBe(vinextFastStaticHitFingerprint(source(name), name));
    });

    it("serves the fast hit after middleware and before the page module loads", () => {
        const code = patched("rscHandler");
        const middleware = code.indexOf("middlewareResult.pathnameEligible");
        const fastHit = code.indexOf("await read__cfniFastStaticHit(");
        const pageLoad = code.indexOf("if (options.ensureRouteLoaded) await traceFindPageComponents(");
        expect(middleware).toBeGreaterThan(0);
        expect(fastHit).toBeGreaterThan(middleware);
        expect(pageLoad).toBeGreaterThan(fastHit);
    });

    it("applies to all three files without touching node_modules", () => {
        const { active, transform } = configure(root);
        expect(active).toBe(true);
        for (const name of NAMES) {
            const id = join(root, VINEXT_FILES[name]);
            expect(transform(source(name), `${id}?v=1`)?.code).toBe(patched(name));
            expect(readFileSync(id, "utf8")).toBe(source(name));
        }
        expect(transform("export {}", join(root, "src/page.js"))).toBeUndefined();
        expect(warn).not.toHaveBeenCalled();
    });

    it("finds a hoisted vinext from a nested project", () => {
        expect(findVinextFastStaticHitProblem(join(root, "apps/web"))).toBeNull();
    });

    it.each([
        ["kvDataAdapter", "if (entry.revalidateAt !== null", "if (this._hasStaleTag() || entry.revalidateAt !== null"],
        ["pageCache", "function buildAppPageCachedResponse(", "function buildCachedPage("],
        ["rscHandler", "const cachePathname = ", "const cachePathname = options.newCheck || "],
        ["rscHandler", 'import { getCdnCacheAdapter } from "../shims/cdn-cache.js";', 'import { getCdnCacheAdapter } from "../shims/cdn.js";'],
    ] as const)("leaves every file alone when vinext changed %s", (name, search, replacement) => {
        expect(source(name)).toContain(search);
        writeProjectFile(root, VINEXT_FILES[name], source(name).replace(search, () => replacement));
        const { active, transform } = configure(root);
        expect(active).toBe(false);
        for (const other of NAMES) expect(transform(source(other), join(root, VINEXT_FILES[other]))).toBeUndefined();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("was NOT applied"));
    });

    it("leaves vinext alone when the KV adapter is not installed", () => {
        rmSync(join(root, "node_modules/@vinext"), { recursive: true });
        expect(findVinextFastStaticHitProblem(root)).toContain("@vinext/cloudflare/dist/cache/kv-data-adapter.runtime.js was not found");
        expect(configure(root).active).toBe(false);
    });

    it("skips a file that another plugin changed first", () => {
        const { transform } = configure(root);
        expect(transform("export {}", join(root, VINEXT_FILES.pageCache))).toBeUndefined();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("left unpatched"));
    });
});

describe("fast hit with a query string", () => {
    type Build = (hit: object, options: object) => Response | null;
    const code = patched("pageCache");
    const start = code.indexOf("function build__cfniFastStaticHitResponse(");
    const build = new Function(
        "buildAppPageCachedResponse",
        "__cfniBufferedResponse",
        "markFrameworkLinkHeaders",
        "hasQueryInvariantRenderProof",
        `${code.slice(start, code.indexOf("\n}\n", start) + 3)}return build__cfniFastStaticHitResponse;`,
    )(
        () => new Response(" "),
        { markFullyBufferedBody: (response: Response) => response },
        () => undefined,
        (observation?: { proven: boolean }) => observation?.proven === true,
    ) as Build;
    const hit = (value: object): object => ({ body: "<p>page</p>", field: "html", value, cacheControl: { revalidate: 60 } });

    it.each([
        ["prerendered at build", { prerendered: true }],
        ["proven not to read the query", { renderObservation: { proven: true } }],
    ])("serves a page %s", async (_name, value) => {
        expect(await build(hit(value), { hasRequestSearchParams: true })?.text()).toBe("<p>page</p>");
    });

    it.each([
        ["without proof", {}],
        ["that may read the query", { renderObservation: { proven: false } }],
    ])("leaves a page %s to vinext", async (_name, value) => {
        expect(build(hit(value), { hasRequestSearchParams: true })).toBeNull();
        expect(await build(hit(value), { hasRequestSearchParams: false })?.text()).toBe("<p>page</p>");
    });

    it("tells the cache read whether the request has a query", () => {
        const handler = patched("rscHandler");
        expect(handler).toContain("hasRequestSearchParams: getResolvedSearchParams().size > 0,");
        expect(handler).toContain("hasRequestSearchParams: input.hasRequestSearchParams,");
    });
});

interface StoredPage { kind: string; html?: string; rscData?: ArrayBuffer; headers?: Record<string, string>; status?: number }
interface FastHit { body: Uint8Array; field: string; value: StoredPage; cacheControl: { revalidate: number } }
interface CacheHandler {
    get(key: string): Promise<{ value: StoredPage & { data: { body: string } }; cacheState?: string } | null>;
    set(key: string, value: object, ctx: object): Promise<void>;
    revalidateTag(tag: string): Promise<void>;
    __cfniFastStaticHit(key: string): Promise<FastHit | null>;
}
type CreateAdapter = (args: { env: object; options: object }) => CacheHandler;

const KEY = "app:v2:build:/blog:html";
const CTX = { tags: ["blog", "_N_T_/en/blog"], cacheControl: { revalidate: Infinity } };
const page = (html: string): StoredPage => ({ kind: "APP_PAGE", html, headers: { link: "</a>" }, status: 200 });
const wait = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms); });

function createKv() {
    const store = new Map<string, string | ArrayBuffer>();
    const read = (key: string, type?: string): string | ArrayBuffer | null => {
        const value = store.get(key);
        if (value === undefined) return null;
        const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
        return type === "arrayBuffer" ? bytes.slice().buffer : new TextDecoder().decode(bytes);
    };
    return {
        store,
        get: async (key: string | string[], options?: { type?: string }) =>
            Array.isArray(key) ? new Map(key.map((name) => [name, read(name, options?.type)])) : read(key, options?.type),
        put: async (key: string, value: string | ArrayBuffer) => { store.set(key, value); },
        delete: async (key: string) => { store.delete(key); },
    };
}

describe("patched KV data adapter", () => {
    let root: string;
    let createAdapter: CreateAdapter;
    let kv: ReturnType<typeof createKv>;
    let handler: CacheHandler;
    const connect = (): CacheHandler => createAdapter({ env: { VINEXT_KV_CACHE: kv }, options: { tagCacheTtlMs: 0 } });

    beforeEach(async () => {
        root = createVinextProject();
        writeProjectFile(root, "node_modules/@vinext/cloudflare/package.json", '{"type":"module"}');
        writeProjectFile(root, "node_modules/@vinext/cloudflare/dist/cache/kv-key.js", readVinextFixture("kv-key.js"));
        writeProjectFile(root, "node_modules/@vinext/cloudflare/dist/utils/cache-control-metadata.js", readVinextFixture("cache-control-metadata.js"));
        writeProjectFile(root, "node_modules/vinext/package.json", '{"type":"module","exports":{"./shims/request-context":"./context.js","./internal/utils/hash":"./hash.js"}}');
        writeProjectFile(root, "node_modules/vinext/context.js", "export const getRequestExecutionContext = () => null;");
        writeProjectFile(root, "node_modules/vinext/hash.js", "export const fnv1a64 = (text) => text;");
        const path = writeProjectFile(root, VINEXT_FILES.kvDataAdapter, patched("kvDataAdapter"));
        createAdapter = ((await import(/* @vite-ignore */ pathToFileURL(path).href)) as { default: CreateAdapter }).default;
        kv = createKv();
        handler = connect();
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    it("returns the same html through both read paths", async () => {
        await handler.set(KEY, page("<p>Привіт ⛷</p>"), CTX);
        const fast = await handler.__cfniFastStaticHit(KEY);
        const slow = await handler.get(KEY);
        expect(new TextDecoder().decode(fast?.body)).toBe("<p>Привіт ⛷</p>");
        expect(slow?.value.html).toBe("<p>Привіт ⛷</p>");
        expect(fast?.value.headers).toEqual(slow?.value.headers);
        expect(fast?.cacheControl.revalidate).toBe(Infinity);
    });

    it("keeps rsc bytes intact", async () => {
        const bytes = new Uint8Array([0, 255, 10, 13, 128]);
        await handler.set(KEY, { kind: "APP_PAGE", html: "", rscData: bytes.buffer, status: 200 }, CTX);
        const slow = await handler.get(KEY);
        expect([...(await handler.__cfniFastStaticHit(KEY))?.body ?? []]).toEqual([...bytes]);
        expect([...new Uint8Array(slow?.value.rscData ?? new ArrayBuffer(0))]).toEqual([...bytes]);
    });

    it.each(["blog", "_N_T_/en/blog"])("misses after %s was revalidated by another isolate", async (tag) => {
        await handler.set(KEY, page("old"), CTX);
        await wait(5);
        await connect().revalidateTag(tag);
        expect(await handler.__cfniFastStaticHit(KEY)).toBeNull();
        expect(await handler.get(KEY)).toBeNull();
    });

    it("leaves a stale page to vinext, which refreshes it", async () => {
        await handler.set(KEY, page("old"), { ...CTX, cacheControl: { revalidate: 0.001 } });
        await wait(10);
        expect(await handler.__cfniFastStaticHit(KEY)).toBeNull();
        expect((await handler.get(KEY))?.cacheState).toBe("stale");
    });

    it("still reads pages stored before the patch", async () => {
        await handler.set(KEY, page("x"), CTX);
        const [storedKey] = [...kv.store.keys()];
        kv.store.set(storedKey, JSON.stringify({ value: page("legacy"), tags: [], lastModified: Date.now(), revalidateAt: null, expireAt: null }));
        expect(await handler.__cfniFastStaticHit(KEY)).toBeNull();
        expect((await handler.get(KEY))?.value.html).toBe("legacy");
    });

    it("misses on a missing, damaged or non-page entry", async () => {
        expect(await handler.__cfniFastStaticHit(KEY)).toBeNull();
        await handler.set(KEY, page("x"), CTX);
        const [storedKey] = [...kv.store.keys()];
        kv.store.set(storedKey, (kv.store.get(storedKey) as ArrayBuffer).slice(0, 20));
        expect(await handler.__cfniFastStaticHit(KEY)).toBeNull();
        expect(await handler.get(KEY)).toBeNull();
        await handler.set("fetch", { kind: "FETCH", data: { body: "hi", headers: {}, url: "" }, revalidate: 60 }, { tags: [] });
        expect((await handler.get("fetch"))?.value.data.body).toBe("hi");
        expect(await handler.__cfniFastStaticHit("fetch")).toBeNull();
    });
});
