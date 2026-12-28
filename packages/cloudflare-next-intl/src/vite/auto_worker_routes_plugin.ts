import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Plugin } from "vite";
import {
    buildWorkerRouteRules,
    configSourceToRoutes,
    listAssetFiles,
    scanAppRoutes,
    scanPagesRoutes,
    type WorkerRoute,
} from "./worker_route_rules.js";

export const WORKER_ROUTES_MANIFEST = "cfni-worker-routes.json";

export interface AutoWorkerRoutesPluginOptions {
    /**
     * Extra `run_worker_first` rules, for example paths that only the
     * middleware knows: `["/go/*", "!/go/logo.png"]`.
     */
    include?: readonly string[];
    /**
     * App directory to scan. Defaults to `src/app` or `app` inside Vite root.
     */
    appDir?: string;
    /**
     * Directory with one `<locale>.json` per locale.
     * @default "./messages"
     */
    messagesDir?: string;
}

export interface ApplyWorkerRoutesOptions {
    /** @default process.cwd() */
    root?: string;
    /**
     * Wrangler config that the build generated.
     * @default "dist/server/wrangler.json"
     */
    configPath?: string;
}

interface WorkerRoutesManifest {
    routes: WorkerRoute[];
    locales: string[];
    include: readonly string[];
}

interface GeneratedWranglerConfig {
    assets?: {
        directory?: string;
        html_handling?: string;
        not_found_handling?: string;
        run_worker_first?: boolean | string[];
    };
}

interface NextConfigRoutes {
    sources: Set<string>;
    basePath: string;
}

const CONFIG_ROUTES_LITERAL = /(?:configRedirects|configRewrites):\s*|__config(?:Redirects|Rewrites)\s*=\s*/g;
const BASE_PATH_LITERAL = /__basePath\s*=\s*("(?:[^"\\]|\\.)*")/;
const SOURCE_LITERAL = /"source":("(?:[^"\\]|\\.)*")/g;
const IMAGE_ENDPOINTS: readonly WorkerRoute[] = [
    { path: "/_next/image", kind: "handler" },
    { path: "/_vinext/image", kind: "handler" },
];

export function readNextConfigRoutes(code: string, into: NextConfigRoutes): void {
    const basePath = BASE_PATH_LITERAL.exec(code)?.[1];
    if (basePath) into.basePath = JSON.parse(basePath) as string;
    for (const match of code.matchAll(CONFIG_ROUTES_LITERAL)) {
        const start = match.index + match[0].length;
        const line = code.slice(start, code.indexOf("\n", start) >>> 0);
        for (const [, source] of line.matchAll(SOURCE_LITERAL)) into.sources.add(JSON.parse(source) as string);
    }
}

function readPrerendered(serverDir: string, locales: readonly string[]): string[] {
    const file = join(serverDir, "vinext-prerender.json");
    if (!existsSync(file)) return [];
    const { routes = [] } = JSON.parse(readFileSync(file, "utf8")) as { routes?: { route: string; path?: string; status?: string }[] };
    return routes
        .filter((route) => route.status === "rendered")
        .map((route) => route.path ?? route.route)
        .flatMap((path) => {
            const locale = locales.find((item) => path === `/${item}` || path.startsWith(`/${item}/`));
            return locale ? [path, path.slice(locale.length + 1) || "/"] : [path];
        });
}

/**
 * Writes `run_worker_first` again from the routes that the build recorded and
 * the files that are in the assets directory now. Call it after a script that
 * adds files to the build output. Does nothing when the project sets
 * `run_worker_first` itself or does not need it.
 */
export function applyWorkerRoutes(options: ApplyWorkerRoutesOptions = {}): string[] | null {
    const configPath = resolve(options.root ?? process.cwd(), options.configPath ?? "dist/server/wrangler.json");
    const serverDir = dirname(configPath);
    const manifestPath = join(serverDir, WORKER_ROUTES_MANIFEST);
    if (!existsSync(configPath) || !existsSync(manifestPath)) return null;

    const config = JSON.parse(readFileSync(configPath, "utf8")) as GeneratedWranglerConfig;
    if (!config.assets?.directory) return null;
    const { routes, locales, include } = JSON.parse(readFileSync(manifestPath, "utf8")) as WorkerRoutesManifest;
    const assetsDir = resolve(serverDir, config.assets.directory);
    const redirectsPath = join(assetsDir, "_redirects");
    const rules = buildWorkerRouteRules({
        routes,
        include,
        files: listAssetFiles(assetsDir),
        redirects: existsSync(redirectsPath) ? readFileSync(redirectsPath, "utf8") : "",
        prerendered: readPrerendered(serverDir, locales),
        htmlPages: config.assets.html_handling !== "none",
    });
    config.assets.run_worker_first = rules.length > 0 ? rules : undefined;
    writeFileSync(configPath, JSON.stringify(config));
    return rules;
}

function firstExisting(root: string, candidates: readonly string[]): string | undefined {
    return candidates.map((candidate) => resolve(root, candidate)).find((candidate) => existsSync(candidate));
}

export function collectWorkerRoutes(root: string, options: AutoWorkerRoutesPluginOptions = {}): Pick<WorkerRoutesManifest, "routes" | "locales"> {
    const messagesDir = resolve(root, options.messagesDir ?? "messages");
    const locales = existsSync(messagesDir)
        ? readdirSync(messagesDir).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -5)).sort()
        : [];
    const appDir = firstExisting(root, options.appDir ? [options.appDir] : ["src/app", "app"]);
    const pagesDir = firstExisting(root, ["src/pages", "pages"]);
    return {
        locales,
        routes: [
            ...(appDir ? scanAppRoutes(appDir, locales) : []),
            ...(pagesDir ? scanPagesRoutes(pagesDir) : []),
        ],
    };
}

export function autoWorkerRoutesPlugin(options: AutoWorkerRoutesPluginOptions = {}): Plugin {
    const nextConfig: NextConfigRoutes = { sources: new Set(), basePath: "" };

    return {
        name: "cfni:auto-worker-routes",
        apply: "build",
        transform(code, id) {
            if (id.includes("virtual:vinext-")) readNextConfigRoutes(code, nextConfig);
        },
        buildApp: {
            order: "post",
            async handler(builder) {
                const { root, logger } = builder.config;
                const configPath = [builder.environments.rsc, builder.environments.ssr]
                    .map((environment) => environment?.config.build.outDir)
                    .concat("dist/server")
                    .filter((dir): dir is string => !!dir)
                    .map((dir) => resolve(root, dir, "wrangler.json"))
                    .find((file) => existsSync(file));
                if (!configPath) return;
                const { assets } = JSON.parse(readFileSync(configPath, "utf8")) as GeneratedWranglerConfig;
                if (!assets?.not_found_handling || assets.not_found_handling === "none") return;
                if (assets.run_worker_first !== undefined) return;
                if (nextConfig.basePath) {
                    logger.warn("[cfni:auto-worker-routes] basePath is not supported; set assets.run_worker_first in the wrangler config");
                    return;
                }

                const { routes, locales } = collectWorkerRoutes(root, options);
                if (routes.length === 0) return;
                const manifest: WorkerRoutesManifest = {
                    routes: [...routes, ...IMAGE_ENDPOINTS, ...[...nextConfig.sources].flatMap(configSourceToRoutes)],
                    locales,
                    include: options.include ?? [],
                };
                writeFileSync(join(dirname(configPath), WORKER_ROUTES_MANIFEST), JSON.stringify(manifest));
                const rules = applyWorkerRoutes({ configPath }) as string[];
                logger.info(`[cfni:auto-worker-routes] run_worker_first: ${rules.length} rules`);
            },
        },
    };
}
