import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Agent, get } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { estimateSlowdown, type LocalCpu } from './cloudflare_estimate.js';
import { splitCpuByRequest, type CpuProfile, type RequestCpu, type RequestWindow } from './cpu_profile.js';
import { readPageType, type PageType } from './page_type.js';
import { REFERENCE_PATH, writeReferenceWorker } from './reference_worker.js';
import { fillRandom } from './request_plan.js';
import { requireFromWrangler, startWrangler } from './wrangler_process.js';

const START_TIMEOUT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 5_000;
const PAUSE_MS = 3;
const REQUESTS_PER_REFERENCE = 10;
const GROUPS_PER_PROFILE = 10;
const WARM_UP_GROUPS = 20;
const BUSY_RATIO = 1.2;
const MAX_REPEATS = 5;
const BUSY_COMPUTER = 0.5;
const SETTLE_MS = 100;
const OTHERS_MS = 400;
const OTHERS_READINGS = 20;
export const NO_ANSWER = 0;
export const REQUEST_HEADERS = { 'user-agent': 'Mozilla/5.0 (cfni-cpu-test) Chrome/140.0', accept: 'text/html', 'accept-encoding': 'gzip, br' };

interface InspectorSocket {
    onopen: () => void;
    onerror: (event: { message: string }) => void;
    onmessage: (event: { data: unknown }) => void;
    send(data: string): void;
    close(): void;
}

export interface MeasuredRequests {
    results: LocalCpu[];
    reference: number;
    slowdown: number;
    busy: number;
}

export interface LocalWorker {
    fetchText(path: string): Promise<string>;
    measureOnce(templates: string[]): Promise<Omit<LocalCpu, 'reference' | 'slowdown'>[]>;
    measure(templates: string[], onProgress: (done: number) => void): Promise<MeasuredRequests>;
    stop(): Promise<void>;
}

// Apple processors have slow cores, listed first, for the background work of the system.
function countFastCores(): number {
    try {
        return Number(execFileSync('sysctl', ['-n', 'hw.perflevel0.logicalcpu'], { stdio: 'pipe' })) || cpus().length;
    } catch {
        return cpus().length;
    }
}

function readCpuTimes(fastCores: number): { used: number; all: number } {
    const times = cpus().slice(-fastCores).map((cpu) => cpu.times);
    const all = times.reduce((sum, { user, nice, sys, idle, irq }) => sum + user + nice + sys + idle + irq, 0);
    return { all, used: all - times.reduce((sum, { idle }) => sum + idle, 0) };
}

async function freePort(): Promise<number> {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return port;
}

function hyperdriveEnv(rootDir: string, config: string): Record<string, string> {
    if (!config.endsWith('.json')) return {};
    const { hyperdrive = [] } = JSON.parse(readFileSync(join(rootDir, config), 'utf8')) as { hyperdrive?: { binding: string }[] };
    return Object.fromEntries(hyperdrive
        .map(({ binding }) => `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`)
        .filter((name) => !process.env[name])
        .map((name) => [name, 'postgres://user:password@127.0.0.1:1/none']));
}

async function connectInspector(rootDir: string, port: number) {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json() as { webSocketDebuggerUrl: string }[];
    const WebSocketClient = requireFromWrangler<new (url: string) => InspectorSocket>(rootDir, 'ws');
    const socket = new WebSocketClient(targets[targets.length - 1].webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
        socket.onopen = resolve;
        socket.onerror = ({ message }) => reject(new Error(message));
    });
    const waiting = new Map<number, (message: { result: never; error?: { message: string } }) => void>();
    let lastId = 0;
    socket.onmessage = ({ data }) => {
        const message = JSON.parse(String(data));
        waiting.get(message.id)?.(message);
        waiting.delete(message.id);
    };
    return {
        close: () => socket.close(),
        send: <T>(method: string, params = {}) => new Promise<T>((resolve, reject) => {
            const id = ++lastId;
            waiting.set(id, ({ result, error }) => error ? reject(new Error(error.message)) : resolve(result));
            socket.send(JSON.stringify({ id, method, params }));
        }),
    };
}

export async function startLocalWorker(rootDir: string, config: string, storageDir: string): Promise<LocalWorker> {
    const port = await freePort();
    const inspectorPort = await freePort();
    const wrapper = writeReferenceWorker(rootDir, config);
    const wrangler = startWrangler(rootDir, [
        'dev', '--local', '-c', wrapper.config, '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(inspectorPort),
        '--persist-to', storageDir, '--show-interactive-dev-session=false',
    ], hyperdriveEnv(rootDir, config));
    const agent = new Agent({ keepAlive: true });
    const request = (path: string) => new Promise<{ status: number; type: PageType }>((resolve) => {
        const noAnswer = () => resolve({ status: NO_ANSWER, type: 'ERROR' });
        const sent = get({ host: '127.0.0.1', port, path, agent, headers: REQUEST_HEADERS }, (response) => {
            response.resume();
            response.on('error', noAnswer);
            response.on('end', () => {
                const status = response.statusCode ?? NO_ANSWER;
                resolve({ status, type: readPageType(path, status, response.headers) });
            });
        });
        sent.on('error', noAnswer);
        sent.setTimeout(REQUEST_TIMEOUT_MS, () => sent.destroy());
    });
    const deadline = performance.now() + START_TIMEOUT_MS;
    while (!/Ready on/.test(wrangler.output())) {
        if (wrangler.child.exitCode !== null || performance.now() > deadline) {
            await wrangler.stop();
            wrapper.remove();
            throw new Error(`The local Worker did not start:\n${wrangler.output().slice(-2000)}`);
        }
        await sleep(100);
    }
    const inspector = await connectInspector(rootDir, inspectorPort).catch(async (error) => {
        await wrangler.stop();
        wrapper.remove();
        throw error;
    });
    await inspector.send('Profiler.enable');
    await inspector.send('Profiler.setSamplingInterval', { interval: 100 });

    const profileRequests = async (paths: string[]): Promise<(RequestCpu & { status: number; type: PageType; isReference: boolean })[]> => {
        const startSentAt = performance.now();
        await inspector.send('Profiler.start');
        const startedAt = performance.now();
        const windows: RequestWindow[] = [];
        const answers: { status: number; type: PageType }[] = [];
        for (const path of paths) {
            const start = performance.now();
            answers.push(await request(path));
            windows.push({ start, end: performance.now() });
            await sleep(PAUSE_MS);
        }
        const { profile } = await inspector.send<{ profile: CpuProfile }>('Profiler.stop');
        return splitCpuByRequest(profile, windows, startSentAt, startedAt).map((cpu, i) => ({ ...cpu, ...answers[i], isReference: paths[i] === REFERENCE_PATH }));
    };

    let reference = 0;
    let busy = 0;
    const readReference = ({ cpu, gc }: RequestCpu) => cpu - gc;
    const withReferences = (groups: string[][]) => profileRequests([...groups.flatMap((group) => [REFERENCE_PATH, ...group.map(fillRandom)]), REFERENCE_PATH]);

    // The lower quarter: the time of the reference task when nothing disturbs it.
    const warmUp = async (groups: string[][]) => {
        const results = await withReferences(Array.from({ length: WARM_UP_GROUPS }, (_, i) => groups[i % groups.length]));
        const references = results.filter((result) => result.isReference).slice(WARM_UP_GROUPS / 2).map(readReference).sort((a, b) => a - b);
        reference = references[Math.floor(references.length / 4)];
    };

    // The computer can be busy with something else. The reference task before and
    // after every group of requests shows it, and such a group is sent again.
    const measureGroups = async (groups: string[][], repeats: number): Promise<LocalCpu[]> => {
        const results = await withReferences(groups);
        const good: LocalCpu[] = [];
        const again: string[][] = [];
        let at = 0;
        for (const group of groups) {
            const before = readReference(results[at]);
            const after = readReference(results[at + group.length + 1]);
            const isBusy = Math.max(before, after) > reference * BUSY_RATIO;
            if (isBusy && repeats > 0) again.push(group);
            else {
                if (isBusy) busy += group.length;
                good.push(...group.map((page, i) => ({ page, ...results[at + 1 + i], reference: isBusy ? (before + after) / 2 : reference, slowdown: 1 })));
            }
            at += group.length + 1;
        }
        return again.length === 0 ? good : [...good, ...await measureGroups(again, repeats - 1)];
    };

    return {
        fetchText: async (path) => {
            try {
                const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { 'user-agent': REQUEST_HEADERS['user-agent'] }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
                return response.ok ? await response.text() : '';
            } catch {
                return '';
            }
        },
        measureOnce: async (templates) => {
            const results = await profileRequests(templates.map(fillRandom));
            return templates.map((page, i) => ({ page, ...results[i] }));
        },
        measure: async (templates, onProgress) => {
            const groups: string[][] = [];
            for (let i = 0; i < templates.length; i += REQUESTS_PER_REFERENCE) groups.push(templates.slice(i, i + REQUESTS_PER_REFERENCE));
            const fastCores = countFastCores();
            const others = { used: 0, all: 0 };
            // The test itself does nothing here, so this is the work of other programs.
            const readOthers = async () => {
                await sleep(SETTLE_MS);
                const before = readCpuTimes(fastCores);
                await sleep(OTHERS_MS);
                const after = readCpuTimes(fastCores);
                others.used += after.used - before.used;
                others.all += after.all - before.all;
            };
            await warmUp(groups);
            busy = 0;
            const results: LocalCpu[] = [];
            await readOthers();
            const profiles = Math.ceil(groups.length / GROUPS_PER_PROFILE);
            const readEvery = Math.max(1, Math.floor(profiles / OTHERS_READINGS));
            for (let i = 0; i < groups.length; i += GROUPS_PER_PROFILE) {
                results.push(...await measureGroups(groups.slice(i, i + GROUPS_PER_PROFILE), MAX_REPEATS));
                if ((i / GROUPS_PER_PROFILE + 1) % readEvery === 0) await readOthers();
                onProgress(Math.min(1, (i + GROUPS_PER_PROFILE) / groups.length));
            }
            const usedByOthers = others.used / others.all;
            const slowdown = estimateSlowdown(usedByOthers);
            return { results: results.map((result) => ({ ...result, slowdown })), reference, slowdown, busy: usedByOthers > BUSY_COMPUTER ? results.length : busy };
        },
        stop: async () => {
            inspector.close();
            agent.destroy();
            await wrangler.stop();
            wrapper.remove();
        },
    };
}
