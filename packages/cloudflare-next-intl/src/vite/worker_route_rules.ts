import { existsSync, readdirSync, readFileSync, type Dirent } from "node:fs";
import { join, resolve } from "node:path";

export const MAX_WORKER_ROUTE_RULES = 100;
export const MAX_WORKER_ROUTE_RULE_LENGTH = 100;

export interface WorkerRoute {
    /** URL path where `*` matches any characters, like in `run_worker_first`. */
    path: string;
    kind: "page" | "handler" | "config";
    /** The page has `dynamicParams = false`: only its prerendered paths exist. */
    closed?: boolean;
}

/** Locales of the app: the names of its `messages/*.json` files. */
export function readMessageLocales(root: string, messagesDir = "messages"): string[] {
    const directory = resolve(root, messagesDir);
    if (!existsSync(directory)) return [];
    return readdirSync(directory).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -5)).sort();
}

export interface WorkerRouteRulesInput {
    routes: readonly WorkerRoute[];
    /** Files of the assets directory, relative, with `/`. */
    files: readonly string[];
    /** Content of the assets directory's `_redirects`. */
    redirects?: string;
    /** Paths that the build prerendered, also without their locale prefix. */
    prerendered?: readonly string[];
    /** Extra `run_worker_first` rules. */
    include?: readonly string[];
    /** `false` when `html_handling` is `"none"`: `/about` is not served from `about.html`. */
    htmlPages?: boolean;
}

const PAGE_FILE = /^page\.(?:tsx?|jsx?|mdx?)$/;
const ROUTE_FILE = /^route\.(?:tsx?|jsx?)$/;
const METADATA_FILE = /^(sitemap|robots|manifest|favicon|icon|apple-icon|opengraph-image|twitter-image)\d*\.(?:tsx?|jsx?|xml|txt|json|webmanifest|ico|jpe?g|png|svg|gif)$/;
const METADATA_PATHS: Record<string, readonly string[]> = {
    sitemap: ["sitemap.xml", "sitemap/*"],
    robots: ["robots.txt"],
    manifest: ["manifest.webmanifest"],
    favicon: ["favicon.ico"],
};
const PAGES_FILE = /^(.+)\.(?:tsx?|jsx?|mdx?)$/;
const PAGES_SPECIAL = new Set(["/_app", "/_document", "/_error", "/404", "/500"]);
const CLOSED_PARAMS = /export\s+const\s+dynamicParams\s*(?::\s*boolean\s*)?=\s*false\b/;

function readDirectory(dir: string): Dirent[] {
    return readdirSync(dir, { withFileTypes: true }).sort((a, b) => Number(a.name > b.name) - Number(a.name < b.name));
}

function toPath(segments: readonly string[]): string {
    return `/${segments.join("/")}`;
}

/** Turns the segments of a file-system route into paths; `[[...x]]` gives the path with and without it. */
function segmentsToPaths(segments: readonly string[], locales: readonly string[]): string[] {
    const heads: string[][] = segments[0] === "[locale]"
        ? [[], ...(locales.length > 0 ? locales : ["*"]).map((locale) => [locale])]
        : [[]];
    const rest = segments[0] === "[locale]" ? segments.slice(1) : segments;
    const literal = rest.map((segment) => {
        const glob = segment.replace(/\[+[^\]]+\]+/g, "*");
        return encodeURI(glob.replace(/^%5F/i, "_"));
    });
    const optional = rest.at(-1)?.startsWith("[[") ?? false;
    return heads.flatMap((head) => [
        ...(optional ? [toPath([...head, ...literal.slice(0, -1)])] : []),
        toPath([...head, ...literal]),
    ]);
}

export function scanAppRoutes(appDir: string, locales: readonly string[] = []): WorkerRoute[] {
    const routes: WorkerRoute[] = [];
    const visit = (dir: string, segments: readonly string[]): void => {
        for (const entry of readDirectory(dir)) {
            const { name } = entry;
            const file = join(dir, name);
            if (entry.isDirectory()) {
                if (/^[_.]|^\(\.|^node_modules$/.test(name)) continue;
                visit(file, /^@|^\(.*\)$/.test(name) ? segments : [...segments, name]);
            } else if (PAGE_FILE.test(name)) {
                const closed = CLOSED_PARAMS.test(readFileSync(file, "utf8"));
                for (const path of segmentsToPaths(segments, locales)) {
                    routes.push(closed ? { path, kind: "page", closed } : { path, kind: "page" });
                }
            } else if (ROUTE_FILE.test(name)) {
                for (const path of segmentsToPaths(segments, locales)) routes.push({ path, kind: "handler" });
            } else {
                const metadata = METADATA_FILE.exec(name)?.[1];
                if (!metadata) continue;
                for (const leaf of METADATA_PATHS[metadata] ?? [`${metadata}*`]) {
                    for (const path of segmentsToPaths([...segments, leaf], locales)) routes.push({ path, kind: "handler" });
                }
            }
        }
    };
    visit(appDir, []);
    return routes;
}

export function scanPagesRoutes(pagesDir: string): WorkerRoute[] {
    const routes: WorkerRoute[] = [{ path: "/_next/data/*", kind: "handler" }];
    const visit = (dir: string, segments: readonly string[]): void => {
        for (const entry of readDirectory(dir)) {
            if (entry.isDirectory()) {
                visit(join(dir, entry.name), [...segments, entry.name]);
                continue;
            }
            const name = PAGES_FILE.exec(entry.name)?.[1];
            if (!name || name.endsWith(".d")) continue;
            const all = name === "index" ? segments : [...segments, name];
            if (PAGES_SPECIAL.has(toPath(all))) continue;
            for (const path of segmentsToPaths(all, [])) {
                routes.push({ path, kind: segments[0] === "api" ? "handler" : "page" });
            }
        }
    };
    visit(pagesDir, []);
    return routes;
}

/** Converts a `redirects`/`rewrites` source of the Next.js config. */
export function configSourceToRoutes(source: string): WorkerRoute[] {
    const special = source.search(/[:({*\\]/);
    if (special === -1) return [{ path: source, kind: "config" }];
    const prefix = source.slice(0, special);
    const base = prefix.replace(/\/$/, "") || "/";
    return [
        ...(prefix.endsWith("/") ? [{ path: base, kind: "config" as const }] : []),
        { path: `${prefix}*`, kind: "config" },
    ];
}

function matcher(glob: string): (path: string) => boolean {
    const pattern = new RegExp(`^${glob.split("*").map((part) => part.replace(/[\\^$.|?+()[\]{}]/g, "\\$&")).join(".*")}$`);
    return (path) => pattern.test(path);
}

function anyMatcher(globs: readonly string[]): (path: string) => boolean {
    const matchers = globs.map(matcher);
    return (path) => matchers.some((matches) => matches(path));
}

/** Wrangler rejects duplicates and rules that another rule ending in `*` already covers. */
function withoutRedundant(rules: readonly string[]): string[] {
    const unique = [...new Set(rules)];
    const prefixes = unique.filter((rule) => rule.endsWith("*")).map((rule) => ({ rule, prefix: rule.slice(0, -1) }));
    return unique.filter((rule) => !prefixes.some((other) => other.rule !== rule && rule.startsWith(other.prefix)));
}

function shorten(rule: string): string {
    if (rule.length <= MAX_WORKER_ROUTE_RULE_LENGTH) return rule;
    return `${rule.slice(0, rule.lastIndexOf("/", MAX_WORKER_ROUTE_RULE_LENGTH - 2) + 1)}*`;
}

function parseRedirectSources(redirects: string): string[] {
    return redirects
        .split("\n")
        .map((line) => line.trim().split(/\s+/)[0])
        .filter((source) => source.startsWith("/"))
        .map((source) => source.replace(/:[A-Za-z]\w*/g, "*"));
}

function htmlFileToPath(file: string): string {
    return `/${encodeURI(file)}`.replace(/\.html$/, "").replace(/\/index$/, "") || "/";
}

/** Rules for files that a wildcard rule would otherwise send to the Worker. */
function fileExceptions(
    files: readonly string[],
    positives: readonly string[],
    routes: readonly WorkerRoute[],
    isPage: (path: string) => boolean,
    htmlPages: boolean,
): string[] {
    const isWorkerPath = anyMatcher(positives.filter((rule) => rule.includes("*")));
    const exact = new Set(positives);
    const literalPrefixes = [...positives, ...routes.map((route) => route.path)].map((path) => path.split("*")[0]);
    const directoriesWithHtml = new Set<string>();
    for (const file of files) {
        if (!file.endsWith(".html")) continue;
        const parts = file.split("/").slice(0, -1);
        parts.forEach((_, index) => directoriesWithHtml.add(`/${parts.slice(0, index + 1).join("/")}/`));
    }

    return files.flatMap((file) => {
        if (file.endsWith(".html")) {
            const path = htmlFileToPath(file);
            return htmlPages && isPage(path) && isWorkerPath(path) && !exact.has(path) ? [`!${path}`] : [];
        }
        const path = `/${encodeURI(file)}`;
        if (!isWorkerPath(path)) return [];
        const parts = file.split("/").slice(0, -1);
        for (let depth = 1; depth <= parts.length; depth++) {
            const directory = `/${parts.slice(0, depth).join("/")}/`;
            if (directoriesWithHtml.has(directory)) continue;
            if (literalPrefixes.some((prefix) => prefix.startsWith(directory))) continue;
            return [`!${encodeURI(directory)}*`];
        }
        return [`!${path}`];
    });
}

function hasSlashVariant(path: string): boolean {
    return path !== "/" && !path.endsWith("*") && !path.endsWith("/") && !/^\/_|\.[^/]*$/.test(path);
}

/** `/about/` must reach the Worker too: it redirects to `/about`. */
function withSlashVariants(paths: readonly string[]): string[] {
    return withoutRedundant(paths.flatMap((path) => hasSlashVariant(path) ? [path, `${path}/`] : [path]));
}

/** One rule `/about*` instead of `/about` and `/about/`, unless the folder has other rules. */
function joinSlashVariants(paths: readonly string[]): string[] {
    return withoutRedundant(paths.flatMap((path) => {
        if (!hasSlashVariant(path)) return [path];
        const isFolder = paths.some((other) => other.startsWith(`${path}/`) && other !== `${path}/*`);
        return isFolder ? [path, `${path}/`] : [`${path}*`];
    }));
}

/** Merges the largest group of rules with the same first segment into `/segment/*`. */
function mergeLargestGroup(rules: readonly string[]): string[] | null {
    const groups = new Map<string, string[]>();
    for (const rule of rules) {
        const segment = /^\/([^/*]+)\//.exec(rule)?.[1];
        if (segment) groups.set(segment, [...(groups.get(segment) ?? []), rule]);
    }
    const [segment, members] = [...groups].sort((a, b) => b[1].length - a[1].length)[0] ?? ["", []];
    if (members.length < 2) return null;
    return [...rules.filter((rule) => !members.includes(rule)), `/${segment}/*`];
}

export function buildWorkerRouteRules(input: WorkerRouteRulesInput): string[] {
    const { routes, files, prerendered = [], include = [], htmlPages = true } = input;
    const redirectSources = parseRedirectSources(input.redirects ?? "");
    const isRedirect = anyMatcher(redirectSources);
    const htmlPaths = new Set(htmlPages ? files.filter((file) => file.endsWith(".html")).map(htmlFileToPath) : []);
    const isServedWithoutWorker = (path: string): boolean => htmlPaths.has(path) || isRedirect(path);
    const isPage = anyMatcher(routes.filter((route) => route.kind === "page").map((route) => route.path));

    const needsWorker = ({ path, kind, closed }: WorkerRoute): boolean => {
        if (redirectSources.includes(path)) return false;
        if (!path.includes("*")) return kind === "page" ? !isServedWithoutWorker(path) : !isRedirect(path);
        if (!closed) return true;
        const known = prerendered.filter(matcher(path));
        return known.length === 0 || !known.every(isServedWithoutWorker);
    };

    const workerPaths = withoutRedundant(routes.filter(needsWorker).map((route) => shorten(route.path)));
    const included = include.filter((rule) => !rule.startsWith("!"));
    let joined = false;
    let positives = withoutRedundant([...withSlashVariants(workerPaths), ...included]);

    for (;;) {
        const isWorkerGlob = anyMatcher(positives.filter((rule) => rule.includes("*")));
        const negatives = withoutRedundant([
            ...include.filter((rule) => rule.startsWith("!")),
            ...fileExceptions(files, positives, routes, isPage, htmlPages),
            ...redirectSources.filter((source) => isWorkerGlob(source) && !positives.includes(source)).map((source) => `!${source}`),
        ]);
        const rules = [...positives, ...negatives];
        const tooLong = rules.find((rule) => rule.length > MAX_WORKER_ROUTE_RULE_LENGTH);
        if (tooLong) {
            throw new Error(`run_worker_first rule is longer than ${MAX_WORKER_ROUTE_RULE_LENGTH} characters: ${tooLong}`);
        }
        if (rules.length <= MAX_WORKER_ROUTE_RULES) return rules;
        if (!joined) {
            joined = true;
            positives = withoutRedundant([...joinSlashVariants(workerPaths), ...included]);
            continue;
        }
        const merged = mergeLargestGroup(positives);
        if (!merged) {
            throw new Error(`run_worker_first needs ${rules.length} rules, Cloudflare allows ${MAX_WORKER_ROUTE_RULES}`);
        }
        positives = withoutRedundant(merged);
    }
}

/** Files that Cloudflare serves from an assets directory. */
export function listAssetFiles(assetsDir: string): string[] {
    const files: string[] = [];
    const visit = (dir: string, prefix: string): void => {
        for (const entry of readDirectory(dir)) {
            if (entry.name.startsWith(".") && entry.name !== ".well-known") continue;
            if (entry.isDirectory()) visit(join(dir, entry.name), `${prefix}${entry.name}/`);
            else if (prefix !== "" || !["_headers", "_redirects"].includes(entry.name)) files.push(`${prefix}${entry.name}`);
        }
    };
    if (existsSync(assetsDir)) visit(assetsDir, "");
    return files.sort();
}
