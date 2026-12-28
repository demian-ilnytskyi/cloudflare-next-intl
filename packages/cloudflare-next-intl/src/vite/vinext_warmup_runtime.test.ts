// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VINEXT_PAGE_FRAME_MAGIC, VINEXT_WARMUP_FLAG, withVinextStartupWarmup, type VinextWorkerApp } from "./vinext_warmup_runtime.js";

const OPTIONS = { paths: ["/", "/blog"], origin: "https://localhost", kvBinding: "KV", rounds: 2, notFound: false };
const NativeResponse = globalThis.Response;
const flag = (): unknown => (globalThis as unknown as Record<string, unknown>)[VINEXT_WARMUP_FLAG];
const settle = (): Promise<void> => new Promise((done) => { setTimeout(done, 5); });
const hit = (): Response => new Response("page", { headers: { "x-vinext-cache": "HIT" } });

class FakeKv {
    label = "real";
    calls: unknown[][] = [];
    async get(...args: unknown[]): Promise<unknown> { this.calls.push(["get", ...args]); return "real value"; }
    async put(...args: unknown[]): Promise<void> { this.calls.push(["put", ...args]); }
}

describe("withVinextStartupWarmup", () => {
    let kv: FakeKv;
    let warn: ReturnType<typeof vi.spyOn>;
    let error: ReturnType<typeof vi.spyOn>;
    const visit = (app: VinextWorkerApp): Promise<Response> => app.fetch(new Request("https://site.test/real"), { KV: kv, real: true }, {});

    beforeEach(() => {
        kv = new FakeKv();
        warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        warn.mockRestore();
        error.mockRestore();
        expect(globalThis.Response).toBe(NativeResponse);
        expect(flag()).toBeUndefined();
    });

    it("requests every path each round and then serves requests with the real env", async () => {
        const seen: string[] = [];
        const envs: Record<string, unknown>[] = [];
        const app = { extra: 1, fetch: async (request: Request, env: Record<string, unknown>, ctx: unknown) => { (ctx as { waitUntil?: (work: Promise<void>) => void }).waitUntil?.(settle()); seen.push(new URL(request.url).pathname); envs.push(env); return hit(); } };
        const wrapped = withVinextStartupWarmup(app, { KV: kv, OTHER: "x" }, OPTIONS);
        await settle();
        expect(seen).toEqual(["/", "/blog", "/", "/blog"]);
        expect(envs[0].OTHER).toBe("x");
        expect(wrapped.extra).toBe(1);
        expect(await (await visit(wrapped)).text()).toBe("page");
        expect(envs[4]).toEqual({ KV: kv, real: true });
        expect(warn).not.toHaveBeenCalled();
    });

    it.each([
        ["warms the ready 404 page after the pages", () => Promise.resolve(new NativeResponse(null, { status: 404 })), 2],
        ["stops when middleware redirects unknown paths", () => Promise.resolve(new NativeResponse(null, { status: 307 })), 1],
        ["ignores an error of an unknown path", () => Promise.reject(new Error("fetch is not allowed")), 1],
    ])("%s", async (_name, answer, visits) => {
        const seen: string[] = [];
        const app = { fetch: (request: Request, env: Record<string, unknown>) => {
            const { pathname } = new URL(request.url);
            if (!env.real) seen.push(pathname);
            return env.real || pathname === "/" ? Promise.resolve(hit()) : answer();
        } };
        const wrapped = withVinextStartupWarmup(app, { KV: kv }, { ...OPTIONS, paths: ["/"], notFound: true });
        await settle();
        expect(seen).toEqual(["/", "/", ...Array<string>(visits).fill("/__cfni-warmup-not-found")]);
        await visit(wrapped);
        expect(warn).not.toHaveBeenCalled();
    });

    it("answers KV from memory while warming and from the real namespace afterwards", async () => {
        let warmupKv = kv;
        const reads: unknown[] = [];
        const app = { fetch: async (_request: Request, env: Record<string, unknown>) => {
            if (env.real) return hit();
            warmupKv = env.KV as FakeKv;
            reads.push(await warmupKv.get("cache:/:html"), await warmupKv.get("cache:/:rsc"), await warmupKv.get(["a", "b"]), await warmupKv.put("k", "v"));
            return hit();
        } };
        withVinextStartupWarmup(app, { KV: kv }, { ...OPTIONS, paths: ["/"], rounds: 1 });
        await settle();
        const frame = reads[0] as ArrayBuffer;
        const view = new DataView(frame);
        expect(view.getUint32(0)).toBe(VINEXT_PAGE_FRAME_MAGIC);
        const head = JSON.parse(new TextDecoder().decode(frame.slice(8, 8 + view.getUint32(4)))) as { field: string; entry: { value: { kind: string } } };
        expect([head.field, head.entry.value.kind]).toEqual(["html", "APP_PAGE"]);
        expect(reads.slice(1)).toEqual([null, new Map([["a", null], ["b", null]]), undefined]);
        expect(kv.calls).toEqual([]);
        expect(await warmupKv.get("cache:/:html", { type: "arrayBuffer" })).toBe("real value");
        expect(warmupKv.label).toBe("real");
        expect(kv.calls).toEqual([["get", "cache:/:html", { type: "arrayBuffer" }]]);
    });

    it("creates bodiless responses while warming and leaves captured classes working", async () => {
        let Captured = NativeResponse;
        let warmupBody: unknown = "unset";
        const app = { fetch: async (_request: Request, env: Record<string, unknown>) => {
            if (!env.real) { Captured = globalThis.Response; console.error("hidden"); warmupBody = hit().body; }
            return hit();
        } };
        const wrapped = withVinextStartupWarmup(app, { KV: kv }, OPTIONS);
        const warmupConsoleError = console.error;
        await settle();
        expect(warmupBody).toBeNull();
        expect(error).not.toHaveBeenCalled();
        warmupConsoleError("visible");
        expect(error).toHaveBeenCalledWith("visible");
        expect(Captured).not.toBe(NativeResponse);
        expect(await new Captured("later").text()).toBe("later");
        await visit(wrapped);
    });

    it("keeps overrides installed by the app during the warm-up", async () => {
        const appConsoleError = vi.fn();
        class AppResponse extends NativeResponse {}
        const app = { fetch: async () => { console.error = appConsoleError; globalThis.Response = AppResponse; return new AppResponse(null, { headers: { "x-vinext-cache": "HIT" } }); } };
        const original = console.error;
        withVinextStartupWarmup(app, { KV: kv }, OPTIONS);
        await settle();
        expect(console.error).toBe(appConsoleError);
        expect(globalThis.Response).toBe(AppResponse);
        console.error = original;
        globalThis.Response = NativeResponse;
    });

    it("ends a warm-up that never settles on the first request", async () => {
        let release: (response: Response) => void = () => undefined;
        let calls = 0;
        const app = { fetch: (_request: Request, env: Record<string, unknown>) => {
            calls++;
            return env.real ? Promise.resolve(new NativeResponse("real")) : new Promise<Response>((done) => { release = done; });
        } };
        const wrapped = withVinextStartupWarmup(app, { KV: kv }, OPTIONS);
        await settle();
        expect(flag()).toBe(true);
        const response = await visit(wrapped);
        expect(response instanceof globalThis.Response).toBe(true);
        expect(await response.text()).toBe("real");
        release(hit());
        await settle();
        expect(calls).toBe(2);
        await visit(wrapped);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("still running"));
    });

    it.each([
        ["a throwing app", () => Promise.reject(new Error("random is not allowed")), "random is not allowed"],
        ["a redirect", () => Promise.resolve(new NativeResponse(null, { status: 307 })), "/ answered 307 (cache: none)"],
        ["a cache miss", () => Promise.resolve(new NativeResponse(null, { headers: { "x-vinext-cache": "MISS" } })), "/ answered 200 (cache: MISS)"],
    ])("serves requests normally after %s", async (_name, warmupAnswer, message) => {
        const app = { fetch: (_request: Request, env: Record<string, unknown>) => env.real ? Promise.resolve(hit()) : warmupAnswer() };
        const wrapped = withVinextStartupWarmup(app, { KV: kv }, OPTIONS);
        await settle();
        expect(await (await visit(wrapped)).text()).toBe("page");
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(message));
    });

    it("does nothing without the KV binding or during prerender", () => {
        const app = { fetch: vi.fn(async () => hit()) };
        expect(withVinextStartupWarmup(app, {}, OPTIONS)).toBe(app);
        expect(withVinextStartupWarmup(app, { KV: null }, OPTIONS)).toBe(app);
        const unavailable = new Proxy({}, { get() { throw new Error("bindings are unavailable"); } });
        expect(withVinextStartupWarmup(app, unavailable, OPTIONS)).toBe(app);
        vi.stubEnv("VINEXT_PRERENDER", "1");
        expect(withVinextStartupWarmup(app, { KV: kv }, OPTIONS)).toBe(app);
        expect(app.fetch).not.toHaveBeenCalled();
    });
});
