import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, rmSync } from "node:fs";
import type { Plugin, ResolvedConfig } from "vite";
import { createVinextProject, readVinextFixture, writeProjectFile } from "../test_utils/vinext_fixture.js";
import { vinextFastStaticHitPlugin } from "./vinext_fast_static_hit.js";
import { injectVinextStartupWarmup, vinextStartupWarmupPlugin, type VinextStartupWarmupOptions } from "./vinext_startup_warmup.js";

const ENTRY = readVinextFixture("app-router-entry.js");
const OPTIONS = { paths: ["/"], origin: "https://localhost", kvBinding: "VINEXT_KV_CACHE", rounds: 8 };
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
        expect(configure(root, options)(ENTRY, ENTRY_ID)?.code).toContain(JSON.stringify(options));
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
