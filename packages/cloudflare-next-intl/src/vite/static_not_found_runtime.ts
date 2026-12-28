interface AssetsEnv {
    ASSETS?: { fetch(input: string): Promise<Response> };
}

// `/404` is where Cloudflare serves `404.html`; with `html_handling = "none"`
// only the file name itself works.
const PATHS = ["/404", "/404.html"];

/** The 404 page that the build saved, or `null` when it is not available. */
export async function readStaticNotFoundPage(env: AssetsEnv): Promise<ReadableStream | null> {
    if (process.env.VINEXT_PRERENDER === "1") return null;
    try {
        for (const path of PATHS) {
            const response = await env.ASSETS?.fetch(`https://assets.local${path}`);
            if (response?.ok) return response.body;
        }
    } catch (error) {
        console.error("[cloudflare-next-intl] reading the static 404 page failed, rendering it instead:", error);
    }
    return null;
}
