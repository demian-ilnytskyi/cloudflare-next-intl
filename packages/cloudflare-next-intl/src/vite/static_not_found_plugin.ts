import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { NOT_FOUND_FILE, renderNotFoundPage } from "./static_not_found_page.js";

const PLUGIN_NAME = "cfni:static-not-found";
const MARKER = "__cfniReadStaticNotFoundPage";

// The whole block is matched, so the names used by the patch are known to exist.
const RENDER_BLOCK = /\n\t\tconst renderedNotFoundResponse = await traceAppPageRender\("\/404", "render", \(\) => options\.renderNotFound\(\{\n\t\t\tisRscRequest,\n\t\t\tmiddlewareContext,\n\t\t\trequest,\n\t\t\troute: null,\n\t\t\tscriptNonce\n\t\t\}\)\);\n\t\tif \(renderedNotFoundResponse\) return withUnmatchedRouteCacheControl\(renderedNotFoundResponse\);\n\t\toptions\.clearRequestContext\(\);\n\t\tconst headers = new Headers\(\);\n\t\tmergeMiddlewareResponseHeaders\(headers, middlewareContext\.headers\);\n/;

const STATIC_RESPONSE = `
		const staticNotFoundPage = isRscRequest || scriptNonce ? null : await ${MARKER}(__cfniAssetsEnv);
		if (staticNotFoundPage) {
			options.clearRequestContext();
			const staticHeaders = new Headers({ "Content-Type": "text/html; charset=utf-8" });
			mergeMiddlewareResponseHeaders(staticHeaders, middlewareContext.headers);
			return withUnmatchedRouteCacheControl(new Response(staticNotFoundPage, { status: 404, headers: staticHeaders }));
		}`;

function warnSkipped(reason: string): void {
    console.warn(`${PLUGIN_NAME}: ${reason} — unknown pages are rendered by the Worker as before.`);
}

export function isVinextRscHandlerFile(id: string): boolean {
    return id.split("?")[0].replace(/\\/g, "/").endsWith("/vinext/dist/server/app-rsc-handler.js");
}

/** Returns `null` when vinext no longer renders its 404 page the way this expects. */
export function patchStaticNotFound(code: string): string | null {
    if (code.includes(MARKER)) return code;
    if (!RENDER_BLOCK.test(code)) return null;
    const runtime = resolve(dirname(fileURLToPath(import.meta.url)), "static_not_found_runtime.js").replace(/\\/g, "/");
    return [
        'import { env as __cfniAssetsEnv } from "cloudflare:workers";',
        `import { readStaticNotFoundPage as ${MARKER} } from ${JSON.stringify(runtime)};`,
        code.replace(RENDER_BLOCK, (block) => `${STATIC_RESPONSE}${block}`),
    ].join("\n");
}

/**
 * Saves the app's 404 page as a file at build time and answers unknown paths
 * with it. Middleware, redirects and rewrites still run first; only the render
 * is skipped. Only the build output is patched, never `node_modules`.
 */
export function staticNotFoundPlugin(): Plugin[] {
    let patched = false;
    const patchPlugin: Plugin = {
        name: PLUGIN_NAME,
        enforce: "pre",
        apply: "build",
        transform(code, id) {
            if (!isVinextRscHandlerFile(id)) return;
            const result = patchStaticNotFound(code);
            if (result === null) {
                warnSkipped(`${id} no longer has the expected shape, this vinext version may have changed`);
                return;
            }
            patched = true;
            return { code: result, map: null };
        },
    };
    const renderPlugin: Plugin = {
        name: `${PLUGIN_NAME}-page`,
        apply: "build",
        // vinext writes the last files of the server bundle in its own `buildApp`
        // hooks, so this one has to come after them.
        configResolved: {
            order: "post",
            handler(config) {
                const plugins = config.plugins as Plugin[];
                plugins.push(...plugins.splice(plugins.indexOf(renderPlugin), 1));
            },
        },
        buildApp: {
            order: "post",
            async handler(builder) {
                if (!patched) return;
                const { root, logger } = builder.config;
                const serverDir = resolve(root, builder.environments.rsc?.config.build.outDir ?? "dist/server");
                const configPath = resolve(serverDir, "wrangler.json");
                if (!existsSync(configPath)) return;
                const { assets, vars } = JSON.parse(readFileSync(configPath, "utf8")) as {
                    assets?: { directory?: string };
                    vars?: Record<string, unknown>;
                };
                if (!assets?.directory) {
                    warnSkipped("the wrangler config has no assets.directory");
                    return;
                }
                try {
                    await renderNotFoundPage({ root, serverDir, assetsDir: resolve(serverDir, assets.directory), vars });
                    logger.info(`[${PLUGIN_NAME}] unknown pages are answered with ${NOT_FOUND_FILE}`);
                } catch (error) {
                    warnSkipped(`${NOT_FOUND_FILE} was not created: ${(error as Error).message}`);
                }
            },
        },
    };
    return [patchPlugin, renderPlugin];
}
