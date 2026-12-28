import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "vinext_1_3_0");

export const VINEXT_FILES = {
    kvDataAdapter: "node_modules/@vinext/cloudflare/dist/cache/kv-data-adapter.runtime.js",
    pageCache: "node_modules/vinext/dist/server/app-page-cache.js",
    rscHandler: "node_modules/vinext/dist/server/app-rsc-handler.js",
} as const;

export function readVinextFixture(name: string): string {
    return readFileSync(join(FIXTURES, `${name}.txt`), "utf8");
}

export function writeProjectFile(root: string, file: string, code: string): string {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, code, "utf8");
    return path;
}

export function createVinextProject(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "cfni-vinext-")));
    for (const file of Object.values(VINEXT_FILES)) {
        writeProjectFile(root, file, readVinextFixture(file.split("/").at(-1) ?? ""));
    }
    return root;
}
