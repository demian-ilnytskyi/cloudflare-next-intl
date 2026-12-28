import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, rmSync } from "node:fs";
import type { Plugin, ResolvedConfig } from "vite";
import { createVinextProject, readVinextFixture, writeProjectFile } from "../test_utils/vinext_fixture.js";
import { staticNotFoundPlugin } from "./static_not_found_plugin.js";
import { vinextFastStaticHitPlugin } from "./vinext_fast_static_hit.js";
import { injectVinextStartupWarmup, isolateWarmupInitialization, vinextStartupWarmupPlugin, type VinextStartupWarmupOptions } from "./vinext_startup_warmup.js";

const ENTRY = readVinextFixture("app-router-entry.js");
const OPTIONS = { paths: ["/"], origin: "https://localhost", kvBinding: "VINEXT_KV_CACHE", rounds: 8, notFound: false };
const ENTRY_ID = "/app/node_modules/vinext/dist/server/app-router-entry.js";

type ConfigHook = (config: Partial<ResolvedConfig>) => void;
type TransformHook = (code: string, id: string) => { code: string } | undefined;

function configure(root: string, options?: VinextStartupWarmupOptions, fastStaticHit = true): TransformHook {
    const warmup = vinextStartupWarmupPlugin(options);
    const plugins: Plugin[] = fastStaticHit ? [vinextFastStaticHitPlugin(), warmup] : [warmup];
    for (const plugin of plugins) (plugin.configResolved as unknown as ConfigHook)({ root, plugins });
    return warmup.transform as unknown as TransformHook;
}

describe("vinextStartupWarmupPlugin", () => {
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

    it("wraps vinext's worker entry with the default options", () => {
        const code = configure(root)(ENTRY, ENTRY_ID)?.code ?? "";
        expect(code).toContain(`export default __cfniWithWarmup(app_router_entry_default, __cfniEnv, ${JSON.stringify(OPTIONS)});`);
        expect(code).not.toMatch(/as default/);
        const runtime = /from "([^"]+vinext_warmup_runtime)\.js"/.exec(code)?.[1] ?? "";
        expect(existsSync(`${runtime}.ts`)).toBe(true);
        expect(warn).not.toHaveBeenCalled();
    });

    it("passes custom options", () => {
        const options = { paths: ["/blog"], origin: "https://example.com", kvBinding: "CACHE", rounds: 3 };
        expect(configure(root, options)(ENTRY, ENTRY_ID)?.code).toContain(JSON.stringify({ ...options, notFound: false }));
    });

    it("warms the 404 page only when it is a ready file", () => {
        const plugins = [vinextFastStaticHitPlugin(), ...staticNotFoundPlugin(), vinextStartupWarmupPlugin()];
        const [fastStaticHit, , , warmup] = plugins;
        for (const plugin of [fastStaticHit, warmup]) (plugin.configResolved as unknown as ConfigHook)({ root, plugins });
        expect((warmup.transform as unknown as TransformHook)(ENTRY, ENTRY_ID)?.code).toContain('"notFound":true');
    });

    it("ignores other files", () => {
        expect(configure(root)(ENTRY, "/app/src/app-router-entry.js")).toBeUndefined();
    });

    it("is skipped without the fast static hit", () => {
        expect(configure(root, {}, false)(ENTRY, ENTRY_ID)).toBeUndefined();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("vinextFastStaticHit"));
    });

    it("is skipped when the fast static hit was not applied", () => {
        rmSync(`${root}/node_modules/@vinext`, { recursive: true });
        expect(configure(root)(ENTRY, ENTRY_ID)).toBeUndefined();
    });

    it("is skipped when the app has instrumentation", () => {
        writeProjectFile(root, "src/instrumentation.ts", "export function register() {}");
        expect(configure(root)(ENTRY, ENTRY_ID)).toBeUndefined();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("src/instrumentation.ts"));
    });

    describe("with instrumentation that has no register", () => {
        const INIT = "return __applicationInitialization ??= __shareIsolatePromise(__initializeApplication(), ctx);";
        const RSC_ENTRY = `let __applicationInitialization;\nfunction __ensureInstrumentation(ctx) {\n  ${INIT}\n}`;
        type Ensure = (ctx?: unknown) => Promise<void>;
        const globals = globalThis as unknown as Record<string, unknown>;

        function load(initialize: () => Promise<void>): Ensure {
            const create = new Function("__initializeApplication", "__shareIsolatePromise", `${isolateWarmupInitialization(RSC_ENTRY)}\nreturn __ensureInstrumentation;`) as (a: () => Promise<void>, b: (promise: unknown) => unknown) => Ensure;
            return create(initialize, (promise) => promise);
        }

        beforeEach(() => writeProjectFile(root, "instrumentation.ts", "export const onRequestError = report();"));

        afterEach(() => {
            delete globals.__cfniVinextWarmup;
            delete globals.__cfniWarmupInitialization;
        });

        it("is applied when vinext loads the file in the known way", () => {
            writeProjectFile(root, "node_modules/vinext/dist/entries/app-rsc-entry.js", INIT);
            const transform = configure(root);
            expect(transform(ENTRY, ENTRY_ID)?.code).toContain("__cfniWithWarmup");
            expect(transform(RSC_ENTRY, "\0virtual:vinext-rsc-entry")?.code).toContain("__cfniWarmupInitialization");
            expect(transform("export {}", "\0virtual:vinext-rsc-entry")).toBeUndefined();
            expect(warn).not.toHaveBeenCalled();
        });

        it("is skipped when vinext loads it differently", () => {
            expect(configure(root)(ENTRY, ENTRY_ID)).toBeUndefined();
            writeProjectFile(root, "node_modules/vinext/dist/entries/app-rsc-entry.js", "changed");
            expect(configure(root)(ENTRY, ENTRY_ID)).toBeUndefined();
            expect(warn).toHaveBeenCalledWith(expect.stringContaining("unknown way"));
        });

        it("keeps the app that a successful warm-up loaded", async () => {
            const initialize = vi.fn(async () => undefined);
            const ensure = load(initialize);
            globals.__cfniVinextWarmup = true;
            await ensure();
            await ensure();
            globals.__cfniVinextWarmup = undefined;
            await ensure();
            expect(initialize).toHaveBeenCalledTimes(1);
        });

        it.each([
            ["failed", () => Promise.reject(new Error("no random values here"))],
            ["is stuck", () => new Promise<void>(() => undefined)],
        ])("loads the app again when the warm-up %s", async (_name, first) => {
            const initialize = vi.fn(async () => undefined).mockImplementationOnce(first as () => Promise<undefined>);
            const ensure = load(initialize);
            globals.__cfniVinextWarmup = true;
            ensure().catch(() => undefined);
            await Promise.resolve();
            globals.__cfniVinextWarmup = undefined;
            await ensure();
            expect(initialize).toHaveBeenCalledTimes(2);
        });

        it("does not hand over a load that finishes after the warm-up", async () => {
            let finish = (): void => undefined;
            const initialize = vi.fn(async () => undefined).mockImplementationOnce(() => new Promise((done) => { finish = () => done(undefined); }));
            const ensure = load(initialize);
            globals.__cfniVinextWarmup = true;
            const warmup = ensure();
            globals.__cfniVinextWarmup = undefined;
            finish();
            await warmup;
            await ensure();
            expect(initialize).toHaveBeenCalledTimes(2);
        });
    });

    it("leaves an entry of another shape alone", () => {
        expect(configure(root)("export default class Worker {}", ENTRY_ID)).toBeUndefined();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("expected shape"));
        expect(injectVinextStartupWarmup("const app = {};\nexport { app as default };", OPTIONS)).toBeNull();
    });

    it("wraps the entry only once", () => {
        const code = injectVinextStartupWarmup(ENTRY, OPTIONS) ?? "";
        expect(injectVinextStartupWarmup(code, OPTIONS)).toBe(code);
    });
});
