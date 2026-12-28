export const VINEXT_PAGE_FRAME_MAGIC = 1447645745;
export const VINEXT_WARMUP_FLAG = "__cfniVinextWarmup";

export interface VinextWarmupRuntimeOptions {
    paths: string[];
    origin: string;
    kvBinding: string;
    rounds: number;
    /** Also warm up the ready 404 page of `staticNotFound`. */
    notFound: boolean;
}

type WorkerEnv = Record<string, unknown>;

export interface VinextWorkerApp {
    fetch(request: Request, env: WorkerEnv, ctx: unknown): Promise<Response>;
}

type KvMethod = (...args: unknown[]) => unknown;

const NOT_FOUND_PATH = "/__cfni-warmup-not-found";

const WARMUP_HEADERS = {
    accept: "text/html",
    "user-agent": "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/140.0 Safari/537.36",
};

function ignore(): void {
    return undefined;
}

// vinext's build-time prerender swaps `env` for an object that throws on access.
function readKvNamespace(env: WorkerEnv, binding: string): object | null {
    try {
        const kvNamespace = env[binding];
        return typeof kvNamespace === "object" ? kvNamespace : null;
    } catch {
        return null;
    }
}

function createWarmupPageFrame(): ArrayBuffer {
    const head = new TextEncoder().encode(JSON.stringify({
        field: "html",
        entry: {
            value: { kind: "APP_PAGE", status: 200, headers: {} },
            tags: ["__cfni_warmup"],
            lastModified: 1,
            revalidateAt: null,
            expireAt: null,
            cacheControl: { revalidate: false },
        },
    }));
    const frame = new Uint8Array(9 + head.byteLength);
    const view = new DataView(frame.buffer);
    view.setUint32(0, VINEXT_PAGE_FRAME_MAGIC);
    view.setUint32(4, head.byteLength);
    frame.set(head, 8);
    frame[8 + head.byteLength] = 32;
    return frame.buffer;
}

function answerWarmupRead(key: unknown, frame: ArrayBuffer): unknown {
    if (Array.isArray(key)) return new Map(key.map((name) => [name, null]));
    return String(key).endsWith(":html") ? frame : null;
}

/**
 * Runs vinext's cached-page path against an in-memory page while the Worker
 * starts, so a cold isolate does not pay for that code's first run inside a
 * visitor's request. Startup CPU is not billed to a request.
 *
 * Nothing awaits the warm-up: the first real request ends it and restores every
 * global it replaced, so a warm-up that fails or never settles only loses the
 * speed-up.
 */
export function withVinextStartupWarmup<App extends VinextWorkerApp>(
    app: App,
    env: WorkerEnv,
    options: VinextWarmupRuntimeOptions,
): App {
    if (process.env.VINEXT_PRERENDER === "1") return app;
    const kvNamespace = readKvNamespace(env, options.kvBinding);
    if (kvNamespace === null) return app;

    const flags = globalThis as unknown as Record<string, unknown>;
    const NativeResponse = globalThis.Response;
    const nativeConsoleError = console.error;
    const frame = createWarmupPageFrame();
    let warming = true;
    let problem: string | null = "it was still running when the first request arrived";

    const warmupKv = new Proxy(kvNamespace, {
        get(target, property) {
            const member: unknown = Reflect.get(target, property, target);
            if (typeof member !== "function") return member;
            return (...args: unknown[]) => {
                if (!warming) return (member as KvMethod).apply(target, args);
                return Promise.resolve(property === "get" ? answerWarmupRead(args[0], frame) : undefined);
            };
        },
    });

    // workerd refuses to create a Response with a body outside a request. Modules
    // first evaluated during the warm-up can keep this class as their superclass,
    // so it behaves like the native one as soon as the warm-up ends.
    const WarmupResponse = class Response extends NativeResponse {
        constructor(body?: BodyInit | null, init?: ResponseInit) {
            super(warming ? null : body, init);
        }
    };
    const warmupConsoleError = (...args: unknown[]): void => {
        if (!warming) nativeConsoleError.apply(console, args);
    };

    const stop = (): void => {
        if (!warming) return;
        warming = false;
        flags[VINEXT_WARMUP_FLAG] = undefined;
        if (globalThis.Response === WarmupResponse) globalThis.Response = NativeResponse;
        if (console.error === warmupConsoleError) console.error = nativeConsoleError;
    };

    const run = async (): Promise<void> => {
        const warmupEnv = { ...env, [options.kvBinding]: warmupKv };
        const ctx = { waitUntil: ignore, passThroughOnException: ignore };
        const visit = (path: string): Promise<Response> =>
            app.fetch(new Request(new URL(path, options.origin), { headers: WARMUP_HEADERS }), warmupEnv, ctx);
        for (let round = 0; round < options.rounds; round++) {
            for (const path of options.paths) {
                const response = await visit(path);
                if (!warming) return;
                const cacheState = response.headers.get("x-vinext-cache");
                if (response.status !== 200 || cacheState !== "HIT") {
                    problem = `${path} answered ${response.status} (cache: ${cacheState ?? "none"}); list only static pages in \`paths\``;
                    return;
                }
            }
        }
        problem = null;
        if (!options.notFound) return;
        // Middleware may answer unknown paths differently, so this part is optional.
        for (let round = 0; round < options.rounds && warming; round++) {
            const response = await visit(NOT_FOUND_PATH).catch(ignore);
            if (response?.status !== 404) return;
        }
    };

    flags[VINEXT_WARMUP_FLAG] = true;
    globalThis.Response = WarmupResponse;
    console.error = warmupConsoleError;
    run()
        .catch((error: unknown) => {
            problem = String(error);
        })
        .finally(stop);

    return {
        ...app,
        fetch(request: Request, requestEnv: WorkerEnv, ctx: unknown) {
            stop();
            if (problem !== null) {
                console.warn(`[cloudflare-next-intl] vinext startup warm-up did not finish: ${problem}. Requests are served normally.`);
                problem = null;
            }
            return app.fetch(request, requestEnv, ctx);
        },
    };
}
