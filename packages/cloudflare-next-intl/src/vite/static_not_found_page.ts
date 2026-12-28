import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { NOT_FOUND_LOCALE_HEADER } from "./static_not_found_runtime.js";

export const NOT_FOUND_FILE = "404.html";

export interface RenderNotFoundPageOptions {
    /** Project root: `vinext` is resolved from here. */
    root: string;
    /** Directory with the built Worker entry `index.js`. */
    serverDir: string;
    /** Directory that Cloudflare serves files from. */
    assetsDir: string;
    /** `vars` of the generated wrangler config. */
    vars?: Record<string, unknown>;
    /** Locales that get a page of their own in `<locale>/404.html`. */
    locales?: readonly string[];
    /** @default 60000 */
    timeout?: number;
}

const SYSTEM_VARIABLES = ["PATH", "HOME", "TMPDIR", "TEMP", "TMP", "SystemRoot"];

const RENDER_SCRIPT = `
const { mkdirSync, writeFileSync } = await import("node:fs");
const { startProdServer } = await import("vinext/server/prod-server");
const [outDir, serverDir, assetsDir, ...locales] = process.argv.slice(1);
const { port } = await startProdServer({ port: 0, host: "127.0.0.1", outDir, serverDir, noCompression: true, purpose: "prerender", silent: true });
async function render(path, headers) {
    const response = await fetch(\`http://127.0.0.1:\${port}\${path}\`, { headers: { accept: "text/html", ...headers } });
    const html = await response.text();
    return { status: response.status, html: response.status === 404 && /<html[\\s>]/i.test(html) ? html : null };
}
const { status, html } = await render("/404");
if (html === null) {
    process.stderr.write(\`\\nthe app answered \${status} without a 404 page\\n\`, () => process.exit(1));
} else {
    for (const locale of locales) {
        const page = await render(\`/\${locale}/404\`, { ${JSON.stringify(NOT_FOUND_LOCALE_HEADER)}: locale });
        if (page.html === null) continue;
        mkdirSync(\`\${assetsDir}/\${locale}\`, { recursive: true });
        writeFileSync(\`\${assetsDir}/\${locale}/${NOT_FOUND_FILE}\`, page.html);
    }
    writeFileSync(\`\${assetsDir}/${NOT_FOUND_FILE}\`, html);
    process.exit(0);
}
`;

/**
 * Renders the app's 404 page once from the finished build and saves it as
 * `404.html` in the assets directory. A `404.html` that is already there, for
 * example from `public/`, is kept and used for every locale.
 *
 * It runs in its own Node process with only the variables the Worker will have,
 * so build-only variables cannot change the page.
 */
export async function renderNotFoundPage(options: RenderNotFoundPageOptions): Promise<void> {
    const target = join(options.assetsDir, NOT_FOUND_FILE);
    if (existsSync(target)) return;
    const env: Record<string, string> = {};
    for (const name of SYSTEM_VARIABLES) {
        const value = process.env[name];
        if (value !== undefined) env[name] = value;
    }
    for (const [name, value] of Object.entries(options.vars ?? {})) {
        env[name] = typeof value === "string" ? value : JSON.stringify(value);
    }
    env.NODE_ENV = "production";
    env.VINEXT_PRERENDER = "1";

    try {
        await promisify(execFile)(
            process.execPath,
            ["--input-type=module", "--eval", RENDER_SCRIPT, "--", dirname(options.assetsDir), options.serverDir, options.assetsDir, ...options.locales ?? []],
            { cwd: options.root, env: env as NodeJS.ProcessEnv, timeout: options.timeout ?? 60_000, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024 },
        );
    } catch (error) {
        const { stderr, killed } = error as { stderr: string; killed: boolean };
        const lines = stderr.trim().split("\n");
        throw new Error(killed ? "rendering took too long" : lines.reverse().find((line) => /^(?:\w*Error\b|the app answered)/.test(line)) ?? lines[0]);
    }
    if (!existsSync(target)) throw new Error("the app stopped before the page was rendered");
}
