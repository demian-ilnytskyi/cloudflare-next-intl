import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

export const REFERENCE_PATH = '/__cfni_cpu_reference';

// Runs inside the tested Worker between the requests. It allocates almost
// nothing, so it does not cause garbage collection.
const REFERENCE_CODE = `
const memory = new Uint32Array(1 << 19);
const words = new Map(Array.from({ length: 512 }, (_, i) => ['x-word-' + i, i]));
const keys = [...words.keys()];
function cfniCpuReference() {
    let hash = 2166136261;
    for (let i = 0; i < 240000; i++) {
        hash = Math.imul(hash ^ words.get(keys[hash & 511]), 16777619);
        const at = (hash >>> 8) & (memory.length - 1);
        memory[at] = memory[at] + hash;
        hash ^= keys[i & 511].charCodeAt(i & 7);
    }
    return new Response(String(hash));
}
const isReference = (request) => new URL(request.url).pathname === '${REFERENCE_PATH}';
export default typeof app === 'function'
    ? class extends app { fetch(request) { return isReference(request) ? cfniCpuReference() : super.fetch(request); } }
    : { ...app, fetch: (request, env, ctx) => isReference(request) ? cfniCpuReference() : app.fetch(request, env, ctx) };
`;

function readSettings(rootDir: string, config: string) {
    const configPath = join(rootDir, config);
    let settings;
    try {
        settings = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch {
        throw new Error(`${config} is not a JSON file. Pass the config that the build writes, usually dist/server/wrangler.json.`);
    }
    return { settings, configPath, mainPath: join(dirname(configPath), settings.main) };
}

export function readMainPath(rootDir: string, config: string): string {
    return readSettings(rootDir, config).mainPath;
}

export function readWorkerCode(rootDir: string, config: string): string {
    return readFileSync(readMainPath(rootDir, config), 'utf8');
}

export function writeReferenceWorker(rootDir: string, config: string): { config: string; remove: () => void } {
    const { settings, configPath, mainPath } = readSettings(rootDir, config);
    const workerPath = join(dirname(mainPath), `cfni-cpu-test-${process.pid}.js`);
    const newConfigPath = join(dirname(configPath), `cfni-cpu-test-${process.pid}.json`);
    const main = JSON.stringify(`./${basename(mainPath)}`);
    writeFileSync(workerPath, `import app from ${main};\nexport * from ${main};\n${REFERENCE_CODE}`);
    writeFileSync(newConfigPath, JSON.stringify({ ...settings, main: relative(dirname(configPath), workerPath) }));
    const remove = () => {
        process.off('exit', remove);
        rmSync(workerPath, { force: true });
        rmSync(newConfigPath, { force: true });
    };
    process.once('exit', remove);
    return { config: relative(rootDir, newConfigPath), remove };
}
