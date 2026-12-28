import type { Plugin } from "vite";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canPatchStaticNotFound, STATIC_NOT_FOUND_PLUGIN } from "./static_not_found_plugin.js";
import { VINEXT_FAST_STATIC_HIT_PLUGIN, type VinextFastStaticHitPluginApi } from "./vinext_fast_static_hit.js";
import { VINEXT_WARMUP_FLAG, type VinextWarmupRuntimeOptions } from "./vinext_warmup_runtime.js";

export interface VinextStartupWarmupOptions {
    /**
     * Static pages requested while the Worker starts. They must exist and must
     * not redirect.
     * @default ["/"]
     */
    paths?: string[];

    /**
     * KV binding given to vinext's `kvDataAdapter({ binding })`.
     * @default "VINEXT_KV_CACHE"
     */
    kvBinding?: string;

    /**
     * Origin of the warm-up requests. Set it when your middleware checks the host.
     * @default "https://localhost"
     */
    origin?: string;

    /**
     * How many times every path is requested.
     * @default 8
     */
    rounds?: number;
}

const DEFAULT_EXPORT_RE = /export\s*\{\s*([A-Za-z_$][\w$]*)\s+as\s+default\s*\}\s*;?/;
const INJECTED_MARKER = "__cfniWithWarmup";
const INSTRUMENTATION_FILES = ["", "src/"].flatMap((directory) =>
    ["ts", "tsx", "js", "jsx", "mts", "mjs"].map((extension) => `${directory}instrumentation.${extension}`));

const REGISTER_RE = /\bregister\b|export\s*\*/;
const APPLICATION_INIT = "return __applicationInitialization ??= __shareIsolatePromise(__initializeApplication(), ctx);";

function warnSkipped(reason: string): void {
    console.warn(`cfni:vinext-startup-warmup: ${reason} — the warm-up was NOT added.`);
}

/**
 * With an `instrumentation` file vinext loads the app on the first request and
 * keeps that promise for every later one. The warm-up gets a promise of its own,
 * handed over only once it succeeded, so a failed or stuck warm-up never blocks
 * visitors.
 */
export function isolateWarmupInitialization(code: string): string {
    return code.replace(APPLICATION_INIT, () => [
        `if (globalThis.${VINEXT_WARMUP_FLAG} === true) return globalThis.__cfniWarmupInitialization ??= __initializeApplication().then(() => {`,
        `    if (globalThis.${VINEXT_WARMUP_FLAG} === true) __applicationInitialization = Promise.resolve();`,
        "  });",
        `  ${APPLICATION_INIT}`,
    ].join("\n"));
}

function findInstrumentationProblem(root: string): string | null {
    const file = INSTRUMENTATION_FILES.find((candidate) => existsSync(resolve(root, candidate)));
    if (!file) return null;
    if (REGISTER_RE.test(readFileSync(resolve(root, file), "utf8"))) return `\`register\` in ${file} would run outside a request`;
    const entry = resolve(root, "node_modules/vinext/dist/entries/app-rsc-entry.js");
    const isKnown = existsSync(entry) && readFileSync(entry, "utf8").includes(APPLICATION_INIT);
    return isKnown ? null : `vinext loads ${file} in an unknown way, this vinext version may have changed`;
}

export function isVinextAppRouterEntryFile(id: string): boolean {
    return id.split("?")[0].replace(/\\/g, "/").endsWith("/vinext/dist/server/app-router-entry.js");
}

/** Returns `null` when the entry no longer has the shape this wraps. */
export function injectVinextStartupWarmup(code: string, options: VinextWarmupRuntimeOptions): string | null {
    if (code.includes(INJECTED_MARKER)) return code;
    const match = DEFAULT_EXPORT_RE.exec(code);
    if (!match || !new RegExp(`\\b(?:const|var|let)\\s+${match[1].replace(/\$/g, "\\$")}\\s*=\\s*\\{[\\s\\S]*?\\basync\\s+fetch\\s*\\(\\s*request\\s*,\\s*env\\s*,\\s*ctx\\s*\\)`).test(code)) {
        return null;
    }
    const runtime = resolve(dirname(fileURLToPath(import.meta.url)), "vinext_warmup_runtime.js").replace(/\\/g, "/");
    return [
        'import { env as __cfniEnv } from "cloudflare:workers";',
        `import { withVinextStartupWarmup as ${INJECTED_MARKER} } from ${JSON.stringify(runtime)};`,
        code.replace(DEFAULT_EXPORT_RE, () => `export default ${INJECTED_MARKER}(${match[1]}, __cfniEnv, ${JSON.stringify(options)});`),
    ].join("\n");
}

export function vinextStartupWarmupPlugin(options: VinextStartupWarmupOptions = {}): Plugin {
    const runtimeOptions: VinextWarmupRuntimeOptions = {
        paths: options.paths ?? ["/"],
        origin: options.origin ?? "https://localhost",
        kvBinding: options.kvBinding ?? "VINEXT_KV_CACHE",
        rounds: options.rounds ?? 8,
        notFound: false,
    };
    let active = false;

    return {
        name: "cfni:vinext-startup-warmup",
        enforce: "pre",
        apply: "build",
        configResolved(config) {
            const fastStaticHit = config.plugins.find((plugin) => plugin.name === VINEXT_FAST_STATIC_HIT_PLUGIN);
            if (!(fastStaticHit?.api as VinextFastStaticHitPluginApi | undefined)?.isActive()) {
                warnSkipped("it needs `vinextFastStaticHit`, which is off or was not applied");
                return;
            }
            const problem = findInstrumentationProblem(config.root);
            if (problem) {
                warnSkipped(problem);
                return;
            }
            runtimeOptions.notFound = config.plugins.some((plugin) => plugin.name === STATIC_NOT_FOUND_PLUGIN) && canPatchStaticNotFound(config.root);
            active = true;
        },
        transform(code, id) {
            if (!active) return;
            if (id.includes("virtual:vinext-") && code.includes(APPLICATION_INIT)) {
                return { code: isolateWarmupInitialization(code), map: null };
            }
            if (!isVinextAppRouterEntryFile(id)) return;
            const injected = injectVinextStartupWarmup(code, runtimeOptions);
            if (injected === null) {
                warnSkipped(`${id} no longer has the expected shape, this vinext version may have changed`);
                return;
            }
            return { code: injected, map: null };
        },
    };
}
