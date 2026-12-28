import { afterEach, describe, expect, it, vi } from "vitest";
import { readStaticNotFoundPage } from "./static_not_found_runtime.js";

describe("readStaticNotFoundPage", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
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

    it("never answers with the saved page while that page is being rendered", async () => {
        vi.stubEnv("VINEXT_PRERENDER", "1");
        const env = assets(new Response("page"));
        expect(await readStaticNotFoundPage(env)).toBeNull();
        expect(env.ASSETS.fetch).not.toHaveBeenCalled();
    });
});
