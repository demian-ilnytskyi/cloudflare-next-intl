// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";
import { createVinextProject, readVinextFixture, writeProjectFile } from "../test_utils/vinext_fixture.js";
import { patchVinextFastStaticHit } from "./vinext_fast_static_hit.js";
import { renderNotFoundPage } from "./static_not_found_page.js";
import { patchStaticNotFound, staticNotFoundPlugin } from "./static_not_found_plugin.js";

const HANDLER = readVinextFixture("app-rsc-handler.js");
const HANDLER_ID = "/app/node_modules/vinext/dist/server/app-rsc-handler.js";
const logger = { info: vi.fn(), warn: vi.fn() };
let root: string;
let warn: ReturnType<typeof vi.spyOn>;

function writeServer(answer: string): void {
    writeProjectFile(root, "node_modules/vinext/package.json", JSON.stringify({ name: "vinext", type: "module", exports: { "./server/prod-server": { import: "./prod.js" } } }));
    writeProjectFile(root, "node_modules/vinext/prod.js", `
import { createServer } from "node:http";
export async function startProdServer(options) {
    const server = createServer((request, response) => { ${answer} });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    return { server, port: server.address().port };
}`);
}

const ECHO = 'response.writeHead(404).end("<html>" + JSON.stringify([request.url, process.env.IS_BUILDING ?? null, process.env.NAME, process.env.LIMITS, process.env.VINEXT_PRERENDER]) + "</html>");';
const page = (): string => readFileSync(join(root, "dist/client/404.html"), "utf8");
const render = (timeout?: number): Promise<void> => renderNotFoundPage({ root, serverDir: join(root, "dist/server"), assetsDir: join(root, "dist/client"), timeout });

async function build(code = HANDLER, environments: object = {}): Promise<Plugin[]> {
    const plugins = staticNotFoundPlugin();
    (plugins[0].transform as unknown as (code: string, id: string) => unknown)(code, HANDLER_ID);
    await (plugins[1].buildApp as unknown as { handler(builder: object): Promise<void> }).handler({ config: { root, logger }, environments });
    return plugins;
}

beforeEach(() => {
    root = createVinextProject();
    writeProjectFile(root, "dist/client/favicon.ico", "");
    writeProjectFile(root, "dist/server/wrangler.json", JSON.stringify({ assets: { directory: "../client" }, vars: { NAME: "site", LIMITS: { a: 1 } } }));
    writeServer(ECHO);
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    logger.info.mockReset();
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
    warn.mockRestore();
});

describe("patchStaticNotFound", () => {
    it("answers right before vinext renders the page, also with the fast static hit", () => {
        for (const source of [HANDLER, patchVinextFastStaticHit(HANDLER, "rscHandler") ?? ""]) {
            const code = patchStaticNotFound(source) ?? "";
            expect(code).toContain("static_not_found_runtime.js");
            const read = code.indexOf("await __cfniReadStaticNotFoundPage(");
            expect(read).toBeGreaterThan(code.indexOf('setFrameworkRequestRoute("/404"'));
            expect(read).toBeLessThan(code.indexOf('traceAppPageRender("/404"'));
            expect(patchStaticNotFound(code)).toBe(code);
        }
    });

    it("returns null for another vinext shape", () => {
        expect(patchStaticNotFound("export {}")).toBeNull();
    });
});

describe("staticNotFoundPlugin", () => {
    it("saves the page with the Worker's variables only", async () => {
        vi.stubEnv("IS_BUILDING", "true");
        await build();
        expect(page()).toBe('<html>["/404",null,"site","{\\"a\\":1}","1"]</html>');
        expect(logger.info).toHaveBeenCalledTimes(1);
        expect(warn).not.toHaveBeenCalled();
    });

    it("uses the build's own server directory and ignores other files", async () => {
        writeProjectFile(root, "out/server/wrangler.json", JSON.stringify({ assets: { directory: "../client" } }));
        writeProjectFile(root, "out/client/a.js", "");
        const [patch] = await build(HANDLER, { rsc: { config: { build: { outDir: "out/server" } } } });
        expect(existsSync(join(root, "out/client/404.html"))).toBe(true);
        expect((patch.transform as unknown as (code: string, id: string) => unknown)(HANDLER, "/app/other.js")).toBeUndefined();
    });

    it("renders after every other plugin", () => {
        const [, last] = staticNotFoundPlugin();
        const config = { plugins: [last, { name: "vinext" }] };
        (last.configResolved as unknown as { handler(config: object): void }).handler(config);
        expect(config.plugins.map(({ name }) => name)).toEqual(["vinext", "cfni:static-not-found-page"]);
    });

    it("leaves the build alone when vinext changed or there is no wrangler config", async () => {
        await build("export {}");
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("expected shape"));
        rmSync(join(root, "dist/server/wrangler.json"));
        await build();
        writeProjectFile(root, "dist/server/wrangler.json", "{}");
        await build();
        expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("assets.directory"));
        expect(existsSync(join(root, "dist/client/404.html"))).toBe(false);
    });

    it.each([
        ["an empty page", 'response.writeHead(404).end("");', "answered 404 without a 404 page"],
        ["a normal page", 'response.writeHead(200).end("<html></html>");', "answered 200"],
        ["an app that stops", "process.exit(0);", "stopped before"],
        ["an app that crashes", 'throw new Error("no database");', "no database"],
        ["an app that exits with an error", 'process.stderr.write("disk full", () => process.exit(2));', "disk full"],
    ])("warns about %s", async (_name, answer, message) => {
        writeServer(answer);
        await build();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(message));
        expect(existsSync(join(root, "dist/client/404.html"))).toBe(false);
    });
});

describe("renderNotFoundPage", () => {
    it("keeps an existing page and works without system variables", async () => {
        vi.stubEnv("TMPDIR", undefined);
        await render();
        expect(page()).toContain("/404");
        writeProjectFile(root, "dist/client/404.html", "mine");
        await render();
        expect(page()).toBe("mine");
    });

    it("gives up after the timeout", async () => {
        writeServer("");
        await expect(render(700)).rejects.toThrow("too long");
    });
});
