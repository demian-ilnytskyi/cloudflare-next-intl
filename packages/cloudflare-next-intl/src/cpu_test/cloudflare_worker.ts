import http from 'node:http';
import https from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';
import type { CpuResult } from './cpu_report.js';
import { REQUEST_INTERVAL_MS } from './daily_limit.js';
import { REQUEST_HEADERS } from './local_worker.js';
import { fillRandom } from './request_plan.js';
import { parseTailEvents } from './tail_events.js';
import { startWrangler } from './wrangler_process.js';

const REQUEST_TIMEOUT_MS = 30_000;
const TAIL_START_MS = 8_000;
const TAIL_END_MS = 5_000;

// A new connection for every request reaches more servers, so the log returns more of them.
function sendRequest(url: URL): Promise<void> {
    const get = url.protocol === 'http:' ? http.get : https.get;
    return new Promise((resolve) => {
        const request = get(url, { agent: false, headers: REQUEST_HEADERS }, (response) => {
            response.resume();
            response.on('close', resolve);
        });
        request.on('error', () => resolve());
        request.setTimeout(REQUEST_TIMEOUT_MS, () => request.destroy());
    });
}

export async function measureOnCloudflare(rootDir: string, worker: string, baseUrl: string, templates: string[], profile?: string): Promise<CpuResult[]> {
    const tail = startWrangler(rootDir, ['tail', worker, '--format', 'json', ...(profile ? ['--profile', profile] : [])]);
    try {
        await sleep(TAIL_START_MS);
        if (tail.child.exitCode !== null) throw new Error(`wrangler tail failed:\n${tail.output().slice(-2000)}`);
        const pages = new Map<string, string>();
        const sent: Promise<unknown>[] = [];
        for (const template of templates) {
            const path = fillRandom(template);
            pages.set(path, template);
            sent.push(sendRequest(new URL(path, baseUrl)));
            await sleep(REQUEST_INTERVAL_MS);
        }
        await Promise.all(sent);
        await sleep(TAIL_END_MS);
        return parseTailEvents(tail.output()).flatMap(({ path, cpu, status }) => {
            const page = pages.get(path);
            return page === undefined ? [] : [{ page, status, cpu }];
        });
    } finally {
        await tail.stop();
    }
}
