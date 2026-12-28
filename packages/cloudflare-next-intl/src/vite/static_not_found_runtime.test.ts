import { afterEach, describe, expect, it, vi } from "vitest";
import { readRouteNotFoundPage, readStaticNotFoundPage, readUnmatchedNotFoundPage, useNotFoundLocale } from "./static_not_found_runtime.js";
import { VINEXT_WARMUP_FLAG } from "./vinext_warmup_runtime.js";

vi.mock("cloudflare-next-intl-intl/middleware", () => ({ localesSet: new Set(["en"]) }));
const setLocale = vi.hoisted(() => vi.fn());
vi.mock("cloudflare-next-intl-intl/internal/generalIndex", () => ({ setLocale }));

const LOCALES = ["en", "uk"];
/** Assets with only these files. */
const files = (...paths: string[]) => ({
    ASSETS: {
        fetch: vi.fn(async (url: string) => {
            const { pathname } = new URL(url);
            return paths.includes(pathname) ? new Response(pathname) : new Response("", { status: 404 });
        }),
    },
});
const text = async (page: ReadableStream | string | null): Promise<string | null> => page === null ? null : new Response(page).text();

describe("readUnmatchedNotFoundPage", () => {
    it("uses the locale of the path, else the default page", async () => {
        expect(await text(await readUnmatchedNotFoundPage(files("/404", "/uk/404"), "/uk/nope", LOCALES))).toBe("/uk/404");
        expect(await text(await readUnmatchedNotFoundPage(files("/404"), "/uk/nope", LOCALES))).toBe("/404");
        const other = files("/404", "/api/404");
        expect(await text(await readUnmatchedNotFoundPage(other, "/api/nope", LOCALES))).toBe("/404");
        expect(other.ASSETS.fetch).toHaveBeenCalledTimes(1);
    });
});

describe("readRouteNotFoundPage", () => {
    const root = {};
    const shared = {};
    const own = {};
    const route = { routeSegments: ["[locale]", "projects", "[name]"], layoutTreePositions: [0, 1, 2], notFounds: [root, shared, null], notFound: shared };
    const env = files("/404", "/uk/404");
    const read = async (changes: object, params: Record<string, unknown> = { locale: "uk" }): Promise<string | null> =>
        text(await readRouteNotFoundPage(env, { ...route, ...changes }, params, root, LOCALES));

    it("uses the page of the route's locale", async () => {
        expect(await read({})).toBe("/uk/404");
        expect(await read({ notFound: root })).toBe("/uk/404");
        expect(await read({ notFound: null })).toBe("/uk/404");
        expect(await read({}, { locale: "en" })).toBeNull();
    });

    it("leaves routes with their own not-found file alone", async () => {
        expect(await read({ notFound: own, notFounds: [root, shared, own] })).toBeNull();
        expect(await read({ notFound: own })).toBeNull();
        expect(await read({ notFound: own, notFounds: undefined })).toBeNull();
        expect(await read({ notFound: own, notFounds: [own], layoutTreePositions: undefined })).toBeNull();
    });

    it("works without locales", async () => {
        expect(await read({ routeSegments: ["blog", "[slug]"], notFound: root }, { slug: "x" })).toBe("/404");
        expect(await read({ routeSegments: undefined, notFound: null }, {})).toBe("/404");
        expect(await read({ routeSegments: ["blog", "[slug]"] }, { slug: "x" })).toBeNull();
        expect(await read({ routeSegments: ["[slug]"], notFound: root }, { slug: "x" })).toBe("/404");
    });
});

describe("useNotFoundLocale", () => {
    it("sets only locales of the app", async () => {
        expect(await useNotFoundLocale("uk")).toBe(false);
        expect(setLocale).not.toHaveBeenCalled();
        expect(await useNotFoundLocale("en")).toBe(true);
        expect(setLocale).toHaveBeenCalledWith("en");
    });
});

describe("readStaticNotFoundPage", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    const assets = (...answers: Response[]) => ({ ASSETS: { fetch: vi.fn(async (_url: string) => answers.shift() as Response) } });

    it("reads /404, then the file itself", async () => {
        const first = assets(new Response("page"));
        expect(await new Response(await readStaticNotFoundPage(first)).text()).toBe("page");
        expect(first.ASSETS.fetch.mock.calls).toEqual([["https://assets.local/404"]]);
        const second = assets(new Response("", { status: 404 }), new Response("file"));
        expect(await new Response(await readStaticNotFoundPage(second)).text()).toBe("file");
        expect(second.ASSETS.fetch).toHaveBeenLastCalledWith("https://assets.local/404.html");
    });

    it("returns null when there is no page, no binding or an error", async () => {
        expect(await readStaticNotFoundPage(assets(new Response("", { status: 404 }), new Response("", { status: 404 })))).toBeNull();
        expect(await readStaticNotFoundPage({})).toBeNull();
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(await readStaticNotFoundPage({ ASSETS: { fetch: () => Promise.reject(new Error("assets")) } })).toBeNull();
        expect(error).toHaveBeenCalledTimes(1);
    });

    it("does not touch the binding while the Worker warms up", async () => {
        vi.stubGlobal(VINEXT_WARMUP_FLAG, true);
        const env = assets(new Response("page"));
        expect(await readStaticNotFoundPage(env)).toBeTruthy();
        expect(env.ASSETS.fetch).not.toHaveBeenCalled();
    });

    it("never answers with the saved page while that page is being rendered", async () => {
        vi.stubEnv("VINEXT_PRERENDER", "1");
        const env = assets(new Response("page"));
        expect(await readStaticNotFoundPage(env)).toBeNull();
        expect(env.ASSETS.fetch).not.toHaveBeenCalled();
    });
});
