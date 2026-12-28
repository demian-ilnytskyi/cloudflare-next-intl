import { VINEXT_WARMUP_FLAG } from "./vinext_warmup_runtime.js";

interface AssetsEnv {
    ASSETS?: { fetch(input: string): Promise<Response> };
}

interface PageRoute {
    routeSegments?: readonly string[];
    layoutTreePositions?: readonly number[];
    notFound?: unknown;
    notFounds?: readonly unknown[];
}

/** Sent by the build when it renders the 404 page of one locale. */
export const NOT_FOUND_LOCALE_HEADER = "x-cfni-not-found-locale";

/**
 * The 404 page that the build saved, or `null` when it is not available.
 * Cloudflare serves `404.html` as `/404`; with `html_handling = "none"` only the
 * file name itself works.
 */
export async function readStaticNotFoundPage(env: AssetsEnv, locale?: string): Promise<ReadableStream | string | null> {
    if (process.env.VINEXT_PRERENDER === "1") return null;
    // Bindings cannot be read while the Worker starts, and the warm-up drops the body.
    if ((globalThis as unknown as Record<string, unknown>)[VINEXT_WARMUP_FLAG] === true) return "warm-up";
    const path = `${locale ? `/${locale}` : ""}/404`;
    try {
        for (const file of [path, `${path}.html`]) {
            const response = await env.ASSETS?.fetch(`https://assets.local${file}`);
            if (response?.ok) return response.body;
        }
    } catch (error) {
        console.error("[cloudflare-next-intl] reading the static 404 page failed, rendering it instead:", error);
    }
    return null;
}

/** The page for a path without a route: in the locale of the path, else the default one. */
export async function readUnmatchedNotFoundPage(env: AssetsEnv, pathname: string, locales: readonly string[]): Promise<ReadableStream | string | null> {
    const locale = pathname.split("/")[1];
    return (locales.includes(locale) ? await readStaticNotFoundPage(env, locale) : null) ?? readStaticNotFoundPage(env);
}

/**
 * The page for a route with `dynamicParams = false` and unknown params. `null`
 * when the route has its own `not-found` file or there is no page in its locale.
 */
export async function readRouteNotFoundPage(
    env: AssetsEnv,
    route: PageRoute,
    params: Record<string, unknown>,
    rootNotFound: unknown,
    locales: readonly string[],
): Promise<ReadableStream | string | null> {
    const localeParam = /^\[(\w+)\]$/.exec(route.routeSegments?.[0] ?? "")?.[1];
    const value = localeParam && params[localeParam];
    const locale = typeof value === "string" && locales.includes(value) ? value : undefined;
    const isShared = !route.notFound || route.notFound === rootNotFound
        || route.notFounds?.some((module, index) => module === route.notFound && (route.layoutTreePositions?.[index] ?? Infinity) <= (locale ? 1 : 0));
    return isShared ? readStaticNotFoundPage(env, locale) : null;
}

/** During the build only: makes the 404 page use this locale. False when the app does not have it. */
export async function useNotFoundLocale(locale: string): Promise<boolean> {
    const { localesSet } = await import("cloudflare-next-intl-intl/middleware");
    if (!localesSet.has(locale)) return false;
    const { setLocale } = await import("cloudflare-next-intl-intl/internal/generalIndex");
    setLocale(locale);
    return true;
}
