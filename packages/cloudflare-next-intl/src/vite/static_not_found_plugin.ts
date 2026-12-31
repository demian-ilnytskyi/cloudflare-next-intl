import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { resolveVinextFastStaticHitFile } from "./vinext_fast_static_hit.js";
import { NOT_FOUND_FILE, renderNotFoundPage } from "./static_not_found_page.js";
import { NOT_FOUND_LOCALE_HEADER } from "./static_not_found_runtime.js";
import { readMessageLocales } from "./worker_route_rules.js";

export const STATIC_NOT_FOUND_PLUGIN = "cfni:static-not-found";
const MARKER = "__cfniReadStaticNotFoundPage";

// The whole block is matched, so the names used by the patch are known to exist.
const RENDER_BLOCK = /\n\t\tconst renderedNotFoundResponse = await traceAppPageRender\("\/404", "render", \(\) => options\.renderNotFound\(\{\n\t\t\tisRscRequest,\n\t\t\tmiddlewareContext,\n\t\t\trequest,\n\t\t\troute: null,\n\t\t\tscriptNonce\n\t\t\}\)\);\n\t\tif \(renderedNotFoundResponse\) return withUnmatchedRouteCacheControl\(renderedNotFoundResponse\);\n\t\toptions\.clearRequestContext\(\);\n\t\tconst headers = new Headers\(\);\n\t\tmergeMiddlewareResponseHeaders\(headers, middlewareContext\.headers\);\n/;

const DYNAMIC_PARAMS_BLOCK = /const renderedNotFound = (await options\.renderHttpAccessFallbackPage\(404, \{ matchedParams: options\.params \}, options\.middlewareContext\));/;
const FALLBACK_PAGE_RETURN = /renderFallbackPage\(statusCode\)\s*\{([\s\S]*?)return options\.renderHttpAccessFallbackPage\(statusCode, fallbackOptions, null\);/g;

// Marked bodies are sent as they are. Others are copied chunk by chunk in
// JavaScript, which costs more CPU than the rest of the request.
const BUFFERED_RESPONSE = "./fully-buffered-response.js";
const MIDDLEWARE_HEADERS_IMPORT = /^import \{[^}]*\bmergeMiddlewareResponseHeaders\b[^}]*\} from /m;

const RESPONSE_HELPER = `
const __cfniReadyResponses = new WeakSet();
function __cfniNotFoundResponse(page, middlewareContext) {
	const headers = new Headers({ "Content-Type": "text/html; charset=utf-8" });
	mergeMiddlewareResponseHeaders(headers, middlewareContext.headers);
	const response = __cfniMarkFullyBufferedBody(new Response(page, { status: 404, headers }));
	__cfniReadyResponses.add(response);
	return response;
}`;

// Tracing the start of the response copies the body in JavaScript as well.
const TRACED_RESPONSE = "return options.isRscRequest ? response : traceResponseStart(response);";

const STATIC_RESPONSE = `
		const staticNotFoundPage = isRscRequest || scriptNonce ? null : await ${MARKER}(__cfniAssetsEnv, cleanPathname, __cfniLocales);
		if (staticNotFoundPage) {
			options.clearRequestContext();
			return withUnmatchedRouteCacheControl(__cfniNotFoundResponse(staticNotFoundPage, middlewareContext));
		}
		const notFoundLocale = process.env.VINEXT_PRERENDER === "1" ? request.headers.get("${NOT_FOUND_LOCALE_HEADER}") : null;
		if (notFoundLocale) {
			const localeMatch = await __cfniUseNotFoundLocale(notFoundLocale) ? options.matchRoute("/" + notFoundLocale) : null;
			if (!localeMatch) return new Response(null, { status: 204 });
			await options.ensureRouteLoaded?.(localeMatch.route);
			return await options.renderNotFound({ isRscRequest, matchedParams: localeMatch.params, middlewareContext, request, route: localeMatch.route, scriptNonce }) ?? new Response(null, { status: 204 });
		}`;

const STATIC_DYNAMIC_PARAMS = `const staticNotFoundPage = options.isRscRequest || options.scriptNonce ? null : await ${MARKER}(__cfniAssetsEnv, route, options.params, options.rootNotFoundModule, __cfniLocales);
			if (staticNotFoundPage) options.clearRequestContext();
			const renderedNotFound = staticNotFoundPage ? __cfniNotFoundResponse(staticNotFoundPage, options.middlewareContext) : $1;`;

const STATIC_FALLBACK_RETURN = `async renderFallbackPage(statusCode) {$1if (statusCode === 404 && !options.isRscRequest && !options.scriptNonce) {
				const staticNotFoundPage = await __cfniReadStaticNotFoundPage(__cfniAssetsEnv, options.route, options.params, options.rootNotFoundModule, __cfniLocales);
				if (staticNotFoundPage) {
					options.clearRequestContext();
					return __cfniNotFoundResponse(staticNotFoundPage, options.middlewareContext);
				}
			}
			return options.renderHttpAccessFallbackPage(statusCode, fallbackOptions, null);`;

function warnSkipped(reason: string): void {
    console.warn(`${STATIC_NOT_FOUND_PLUGIN}: ${reason} — unknown pages are rendered by the Worker as before.`);
}

function isVinextFile(id: string, file: string): boolean {
    return id.split("?")[0].replace(/\\/g, "/").endsWith(`/vinext/dist/server/${file}`);
}

function patch(code: string, block: RegExp, replacement: string, imports: string, locales: readonly string[]): string | null {
    if (code.includes(MARKER)) return code;
    if (!block.test(code) || !MIDDLEWARE_HEADERS_IMPORT.test(code)) return null;
    const runtime = resolve(dirname(fileURLToPath(import.meta.url)), "static_not_found_runtime.js").replace(/\\/g, "/");
    return [
        'import { env as __cfniAssetsEnv } from "cloudflare:workers";',
        `import { markFullyBufferedBody as __cfniMarkFullyBufferedBody } from ${JSON.stringify(BUFFERED_RESPONSE)};`,
        `import { ${imports} } from ${JSON.stringify(runtime)};`,
        `const __cfniLocales = ${JSON.stringify(locales)};${RESPONSE_HELPER}`,
        code.replace(block, replacement),
    ].join("\n");
}

/** Returns `null` when vinext no longer renders its 404 page the way this expects. */
export function patchStaticNotFound(code: string, locales: readonly string[] = []): string | null {
    if (!code.includes(`from "${BUFFERED_RESPONSE}"`)) return null;
    return patch(code, RENDER_BLOCK, `${STATIC_RESPONSE}$&`, `readUnmatchedNotFoundPage as ${MARKER}, useNotFoundLocale as __cfniUseNotFoundLocale`, locales);
}

/** The same for routes with `dynamicParams = false` that get unknown params. */
export function patchDynamicParamsNotFound(code: string, locales: readonly string[] = []): string | null {
    if (code.includes(MARKER)) return code;
    if (!code.includes(TRACED_RESPONSE)) return null;
    return patch(code, DYNAMIC_PARAMS_BLOCK, STATIC_DYNAMIC_PARAMS, `readRouteNotFoundPage as ${MARKER}`, locales)
        ?.replace(FALLBACK_PAGE_RETURN, STATIC_FALLBACK_RETURN)
        ?.replace(TRACED_RESPONSE, `return __cfniReadyResponses.has(response) ? response : ${TRACED_RESPONSE.slice("return ".length)}`) ?? null;
}

/** True when unknown paths will be answered without rendering the 404 page. */
export function canPatchStaticNotFound(root: string): boolean {
    const file = resolveVinextFastStaticHitFile(root, "rscHandler");
    return file !== null && patchStaticNotFound(readFileSync(file, "utf8")) !== null;
}

/**
 * Saves the app's 404 page as a file at build time and answers unknown paths
 * with it. Middleware, redirects and rewrites still run first; only the render
 * is skipped. Only the build output is patched, never `node_modules`.
 */
export function staticNotFoundPlugin(): Plugin[] {
    let patched = false;
    let locales: string[] = [];
    const patchPlugin: Plugin = {
        name: STATIC_NOT_FOUND_PLUGIN,
        enforce: "pre",
        apply: "build",
        configResolved(config) {
            locales = readMessageLocales(config.root);
        },
        transform(code, id) {
            const isHandler = isVinextFile(id, "app-rsc-handler.js");
            if (!isHandler && !isVinextFile(id, "app-page-dispatch.js")) return;
            const result = (isHandler ? patchStaticNotFound : patchDynamicParamsNotFound)(code, locales);
            if (result === null) {
                warnSkipped(`${id} no longer has the expected shape, this vinext version may have changed`);
                return;
            }
            if (isHandler) patched = true;
            return { code: result, map: null };
        },
    };
    const renderPlugin: Plugin = {
        name: `${STATIC_NOT_FOUND_PLUGIN}-page`,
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
                    await renderNotFoundPage({ root, serverDir, assetsDir: resolve(serverDir, assets.directory), vars, locales });
                    logger.info(`[${STATIC_NOT_FOUND_PLUGIN}] unknown pages are answered with ${NOT_FOUND_FILE}`);
                } catch (error) {
                    warnSkipped(`${NOT_FOUND_FILE} was not created: ${(error as Error).message}`);
                }
            },
        },
    };
    return [patchPlugin, renderPlugin];
}
