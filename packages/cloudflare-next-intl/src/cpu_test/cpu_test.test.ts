import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { estimateCloudflareCpu, estimateSlowdown, spreadCpu } from './cloudflare_estimate.js';
import { measureOnCloudflare } from './cloudflare_worker.js';
import { formatLimitWarning } from './daily_limit.js';
import { buildProject } from './build_project.js';
import { splitCpuByRequest } from './cpu_profile.js';
import { summarizeEstimated, summarizeMeasured } from './cpu_report.js';
import { startLocalWorker } from './local_worker.js';
import { REFERENCE_PATH, writeReferenceWorker } from './reference_worker.js';
import { readPageType } from './page_type.js';
import { readProjectState, readsRequest } from './project_state.js';
import { suggest } from './suggestions.js';
import { formatReport } from './report_text.js';
import { fillRandom, groupByRoute, pickPages, readRoutePaths, readSitemapPaths, withoutRequestIds, wrongAddresses } from './request_plan.js';
import { runCpuTest } from './run_cpu_test.js';
import { parseTailEvents } from './tail_events.js';

vi.mock('./local_worker.js', () => ({ NO_ANSWER: 0, startLocalWorker: vi.fn() }));
vi.mock('./cloudflare_worker.js', () => ({ measureOnCloudflare: vi.fn() }));

const NODES = ['render', '(garbage collector)', '(idle)', ''].map((functionName, i) => ({ id: i + 1, callFrame: { functionName } }));

describe('splitCpuByRequest', () => {
    it('gives samples to their request, ignores idle time and pauses, finds the clock offset', () => {
        const samples = [...Array(20).fill(1), 3, ...Array(30).fill(2), 99];
        const timeDeltas = [5000, ...Array(19).fill(100), 100, 8000, ...Array(29).fill(100), -5];
        const cpu = splitCpuByRequest({ startTime: 1_000_000, nodes: NODES, samples, timeDeltas }, [{ start: 104, end: 108 }, { start: 113, end: 119 }], 99, 102);
        expect(cpu[0].cpu).toBeCloseTo(2, 1);
        expect(cpu[1].cpu).toBeCloseTo(3, 1);
        expect(cpu[1].gc).toBeCloseTo(3, 1);
    });

    it('counts the answers a request waits for', () => {
        const timeDeltas = [1000, 100, 100, 2000, 100, 100, 100, 100];
        const [cpu] = splitCpuByRequest({ startTime: 0, nodes: NODES, samples: Array(8).fill(1), timeDeltas }, [{ start: 0.5, end: 6 }], 0, 0);
        expect(cpu.waits).toBe(1);
        expect(cpu.cpu).toBeCloseTo(0.8);
    });

    it('returns zero for requests without a Worker run and drops samples before the first request', () => {
        expect(splitCpuByRequest({ startTime: 0, nodes: [], samples: [], timeDeltas: [] }, [{ start: 1, end: 2 }], 0, 0)).toEqual([{ cpu: 0, gc: 0, waits: 0 }]);
        const early = splitCpuByRequest({ startTime: 0, nodes: NODES, samples: [4], timeDeltas: [100] }, [{ start: 50, end: 51 }], 0, 0);
        expect(early[0].cpu).toBe(0);
    });
});

describe('request plan', () => {
    it('reads the sitemap and picks pages of every kind', () => {
        const xml = ['', '/uk', '/blogs', '/blogs/a', '/blogs/b?x=1&amp;y=2', '/uk/blogs/a', '/blogs/a'].map((path) => `<url><loc>https://a.com${path}</loc></url>`).join('');
        const paths = readSitemapPaths(xml);
        expect(paths).toEqual(['/', '/uk', '/blogs', '/blogs/a', '/blogs/b', '/uk/blogs/a']);
        expect(pickPages(paths, 5)).toEqual(['/', '/uk', '/blogs', '/blogs/a', '/uk/blogs/a']);
        expect(pickPages(paths, 20)).toHaveLength(6);
        expect(pickPages([], 5)).toEqual([]);
    });

    it('reads the routes of the build', () => {
        const code = 'a={pattern:`/`},{pattern:`/:locale`},{pattern:`/:locale/login`},{pattern:"/:locale/blogs/:slug"},{pattern:`/admin/:path*`},{pattern:`/:locale/bonds/:rest+`},{pattern:e},{servedUrl:`/robots.txt`},{servedUrl:`/[locale]/opengraph-image`}';
        expect(readRoutePaths(code, ['/', '/uk'])).toEqual(['/', '/uk', '/login', '/uk/login', '/blogs/x@', '/uk/blogs/x@', '/admin', '/bonds/x@', '/uk/bonds/x@', '/robots.txt', '/opengraph-image', '/uk/opengraph-image']);
        expect(readRoutePaths('{pattern:`/:locale/a`}', ['/en', '/uk/b'])).toEqual(['/en/a', '/uk/a']);
        expect(readRoutePaths('{pattern:`/:locale/a`}', [])).toEqual(['/a']);
    });

    it.each([
        ['/a', 200, { 'x-vinext-cache': 'MISS' }, 'SSG'],
        ['/a', 404, { 'x-nextjs-cache': 'HIT' }, 'SSG'],
        ['/a', 200, {}, 'SSR'],
        ['/a', 404, {}, '404'],
        ['/a', 307, { 'x-vinext-cache': 'HIT' }, 'REDIRECT'],
        ['/api/a', 405, {}, 'API'],
        ['/api/a', 404, {}, '404'],
        ['/apiary', 200, {}, 'SSR'],
        ['/a', 500, {}, 'ERROR'],
        ['/a', 0, {}, 'ERROR'],
    ])('reads the type of %s with status %i and %o', (path, status, headers, type) => {
        expect(readPageType(path, status, headers)).toBe(type);
    });

    it('groups pages of one route in all languages', () => {
        expect(groupByRoute(['/', '/uk', '/blogs', '/blogs/a', '/uk/blogs/b', '/blogs/x@', '/uk/about', '/bonds/a/b', '/uk/bonds/a/b'])).toEqual([
            { name: '/', pages: ['/', '/uk'] },
            { name: '/blogs', pages: ['/blogs'] },
            { name: '/blogs/*', pages: ['/blogs/a', '/uk/blogs/b'] },
            { name: '/blogs/(unknown)', pages: ['/blogs/x@'] },
            { name: '/uk/about', pages: ['/uk/about'] },
            { name: '/bonds/a/b', pages: ['/bonds/a/b', '/uk/bonds/a/b'] },
        ]);
    });

    it('builds a wrong address for every section', () => {
        expect(wrongAddresses(['/', '/blogs', '/blogs/a', '/blogs/b', '/uk/blogs/a'])).toEqual(['/x@', '/blogs/x@', '/uk/blogs/x@']);
        expect(fillRandom('/blogs/x@')).toMatch(/^\/blogs\/x[a-z0-9]+$/);
        expect(fillRandom('/blogs')).toBe('/blogs');
    });
});

describe('report', () => {
    const results = [{ page: '/a', status: 200, cpu: 1 }, { page: '/a', status: 404, cpu: 13 }, { page: '/b', status: 200, cpu: 14 }, { page: '/b', status: 200, cpu: 12 }];

    it('summarizes measured pages, the heaviest first and all pages last', () => {
        const [b, a, all] = summarizeMeasured(results);
        expect(b).toEqual({ page: '/b', status: '200', count: 2, average: 13, median: 12, p99: 14, overPercent: 100 });
        expect(a).toEqual({ page: '/a', status: '200/404', count: 2, average: 7, median: 1, p99: 13, overPercent: 50 });
        expect(all).toMatchObject({ page: 'all pages', status: '', count: 4, average: 10, overPercent: 75 });
        expect(summarizeMeasured([])).toEqual([]);
    });

    it('spreads estimated pages like the servers of Cloudflare', () => {
        const [page] = summarizeEstimated([{ page: '/a', status: 200, cpu: 4 }], []);
        expect(page.average).toBeCloseTo(4, 1);
        expect(page.p99).toBeGreaterThan(7);
        expect(page.overPercent).toBeLessThan(1);
        const [mixed] = summarizeEstimated([{ page: '/a', status: 200, cpu: 4 }], [{ page: '/a', status: 200, cpu: 14 }, { page: '/b', status: 200, cpu: 50 }]);
        expect(mixed.count).toBe(1);
        expect(mixed.average).toBeCloseTo(6, 1);
        expect(mixed.overPercent).toBeGreaterThan(10);
        const spread = spreadCpu(100);
        expect(spread.reduce((sum, value) => sum + value, 0) / spread.length).toBeCloseTo(100, 0);
        expect([...spread].sort((x, y) => x - y)).toEqual(spread);
    });

    const summary = (page: string, median: number, overPercent: number, status = '200', p99 = median * 2) => ({ page, status, count: 10, average: median, median, p99, overPercent });
    const pages = [summary('/blogs/a', 4, 0.3), summary('/uk/blogs/b', 5, 0.02), summary('/slow', 12, 99, '500/0'), summary('/x@', 6, 7), summary('/tiny', 0.2, 0, '200', 2), summary('/', 0, 0), summary('/uk', 0, 0), summary('all pages', 1, 0.5, '')];
    const report = { firstVisits: [{ page: '/blogs/a', runningCopy: 50, newCopy: 140.4 }], ready: pages, cloudflare: null, notes: ['Busy.'], types: { '/blogs/a': 'SSG', '/uk/blogs/b': 'SSG', '/slow': 'ERROR', '/x@': '404', '/tiny': 'SSR', '/': 'SSR' } as const, suggestions: [{ title: 'Do this: /a/*', text: 'Because.' }], checkedFirstVisits: true, passed: true };

    it('prints the result first, then one row for every route', () => {
        const text = formatReport(report);
        expect(text).toContain('GOOD: 0.5% of visits need more than 10 ms');
        const rows = text.split('\n').filter((line) => /^(?:\/| *-{3}|Page)/.test(line)).map((line) => line.split(/ {2,}/));
        expect(rows.map((row) => row.slice(0, 6)).filter(([name]) => name.startsWith('/'))).toEqual([
            ['/slow', 'ERROR', 'TOO SLOW', '12 ms', '24 ms', '99%'],
            ['/(unknown)', '404', 'SOMETIMES SLOW', '6 ms', '12 ms', '7.0%'],
            ['/blogs/* (2 pages)', 'SSG', 'OK', '4 ms', '8 ms', '0.3%'],
            ['/tiny', 'SSR', 'OK', 'under 1 ms', '2 ms', '0%'],
            ['/ (2 pages)', 'STATIC', 'OK', '0 ms', '0 ms', '0%'],
        ]);
        expect(text).toMatch(/\/blogs\/\* .* 50-140 ms\n/);
        expect(text).toMatch(/\/slow .* under 10 ms\n/);
        expect(text).toContain('- Type SSG: built on the first visit');
        expect(text).not.toContain('Type API');
        expect(text).toContain('- /slow answered with an error (500/no answer)');
        expect(text).toContain('WHAT TO IMPROVE\n\n1. Do this: /a/*\n   Because.\n\nPAGES');
        expect(text).toContain('- Busy.');
        expect(text).toContain('SSG pages that take more than 10 ms then: /blogs/a.');
        expect(text).not.toContain('Also not in this number');
        expect(formatReport({ ...report, firstVisits: [{ page: '/x@', runningCopy: 12, newCopy: 40 }] })).toContain('Also not in this number: the first visit after a deploy of /(unknown).');
        expect(text).not.toContain('Every page');
    });

    it('prints markdown with every page and the real times', () => {
        const text = formatReport({ ...report, passed: false, firstVisits: [], checkedFirstVisits: false, suggestions: [], cloudflare: [summary('/', 2, 0.02), summary('all pages', 2, 0)] }, true);
        expect(text).toContain('**BAD: 0.5% of visits');
        expect(formatReport({ ...report, types: { ...report.types, '/x@': '404' }, ready: [summary('/x@', 0, 0, '404', 0), summary('all pages', 0, 0, '')] })).toContain('/(unknown)   404');
        expect(text).toContain('**BAD: 0.5% of visits');
        expect(text).toContain('## Real times from Cloudflare\n\n| Page');
        expect(text).toMatch(/\| `\/` +\| SSR +\| OK +\| 2 ms +\| 4 ms +\| 0\.02% +\| - /);
        expect(formatReport({ ...report, ready: [summary('/a', 1, 0.0012), summary('all pages', 1, 0.0012, '')] })).toContain('0.0012%');
        expect(text).toContain('## What to improve\n\nNothing found.');
        expect(formatReport(report, true)).toContain('1. **Do this: /a/\\*');
        expect(text).toContain('not tested');
        expect(text).toMatch(/<summary>Every page<\/summary>\n\n\| Page[\s\S]*`\/uk\/blogs\/b`/);
        const onlyFiles = formatReport({ ...report, firstVisits: [], notes: [], ready: pages.slice(5) });
        expect(onlyFiles).not.toContain('PLEASE NOTE');
        expect(formatReport({ ...report, cloudflare: [] })).not.toContain('REAL TIMES');
    });

    it('counts code, garbage collection and waiting apart', () => {
        const request = { page: '/a', type: 'SSG' as const, status: 200, reference: 2, slowdown: 1, waits: 0, gc: 0, cpu: 1 };
        const cpu = estimateCloudflareCpu([request, request, { ...request, waits: 2 }, { ...request, gc: 0.5, cpu: 1.5 }, { ...request, gc: 3, cpu: 5 }]);
        expect(cpu[0]).toBeCloseTo(6.5);
        expect(cpu[2]).toBeCloseTo(7.7);
        expect(cpu[3]).toBeCloseTo(7.3);
        expect(cpu[4]).toBeCloseTo(12.9);
    });

    it('removes the slowdown of a busy computer', () => {
        expect(estimateSlowdown(0.04)).toBe(1);
        expect(estimateSlowdown(0.24)).toBeCloseTo(1.17);
        expect(estimateSlowdown(1)).toBe(1.5);
        const request = { page: '/a', type: 'SSG' as const, status: 200, reference: 2, slowdown: 1.5, waits: 1.5, gc: 0, cpu: 1.5 };
        expect(estimateCloudflareCpu([request])[0]).toBeCloseTo(7.175);
    });

    it('reads events of wrangler tail', () => {
        const event = (value: object) => JSON.stringify(value, null, 2);
        const output = `Connected\n${event({ cpuTime: 4, event: { request: { url: 'https://a.com/x?y=1' }, response: { status: 404 } } })}\n${event({ cpuTime: 1, event: { cron: '*' } })}\n${event({ cpuTime: 2, event: { request: { url: 'https://a.com/' } } })}\n{ "cut`;
        expect(parseTailEvents(output)).toEqual([{ path: '/x?y=1', cpu: 4, status: 404 }, { path: '/', cpu: 2, status: 0 }]);
    });
});

describe('suggestions', () => {
    const page = (path: string, median = 3) => ({ page: path, status: '200', count: 10, average: median, median, p99: median * 2, overPercent: 0 });
    const all = page('all pages');
    const on = { isVinext: true, isBuildOld: false, options: { vinextFastStaticHit: 'on', vinextStartupWarmup: 'on', staticNotFound: 'on' } } as const;
    const notInBuild = { ...on, options: { ...on.options, staticNotFound: 'not in build' } } as const;
    const off = { ...on, options: { vinextFastStaticHit: 'off', vinextStartupWarmup: 'off', staticNotFound: 'off' } } as const;
    const titles = (...args: Parameters<typeof suggest>) => suggest(...args).map(({ title }) => title);

    it('suggests nothing for a good project', () => {
        const ready = [page('/'), page('/file', 0), page('/x@'), page('/cart'), page('/icon'), all];
        expect(suggest({ ready, types: { '/': 'SSG', '/file': 'SSR', '/x@': '404', '/cart': 'SSR', '/icon': 'SSG' }, firstVisits: [] }, on, ['/file'])).toEqual([]);
    });

    it('suggests options that are off, and only the useful ones', () => {
        const types = { '/': 'SSG', '/x@': '404' } as const;
        expect(titles({ ready: [page('/'), page('/x@', 14), all], types, firstVisits: [] }, off, [])).toEqual(['staticNotFound', 'vinextFastStaticHit', 'vinextStartupWarmup'].map((name) => `Turn on ${name}: true in cloudflareNextIntl() in vite.config`));
        expect(titles({ ready: [page('/x@'), all], types, firstVisits: [] }, off, [])).toHaveLength(1);
        expect(titles({ ready: [page('/x@'), all], types, firstVisits: [] }, { ...off, isVinext: false }, [])).toEqual([]);
        expect(titles({ ready: [page('/x@'), all], types, firstVisits: [] }, notInBuild, [])).toEqual([]);
    });

    it('suggests changes of pages', () => {
        const types = { '/about': 'SSR', '/uk/about': 'SSR', '/feed': 'SSR', '/blogs/x@': 'SSG', '/shop/x@': '404', '/opengraph-image': 'SSG', '/blogs': 'SSG' } as const;
        const ready = [...Object.keys(types).map((path) => page(path, 20)), all];
        const firstVisits = ['/blogs', '/blogs/x@', '/opengraph-image', '/about'].map((path) => ({ page: path, runningCopy: 30, newCopy: 90 }));
        expect(titles({ ready, types, firstVisits }, on, ['/about', '/uk/about'])).toEqual([
            'Make SSG from SSR: /about',
            'Make the SSR pages lighter: /feed',
            'Do not build pages for wrong links: /blogs/(unknown), /shop/(unknown)',
            'Save the picture as a file: /opengraph-image',
        ]);
    });

    it('reads the options and the age of the build', () => {
        const rootDir = mkdtempSync(join(tmpdir(), 'cfni-cpu-test-unit-'));
        mkdirSync(join(rootDir, 'dist/chunks'), { recursive: true });
        mkdirSync(join(rootDir, 'src/app'), { recursive: true });
        writeFileSync(join(rootDir, 'dist/wrangler.json'), '{"main":"index.js"}');
        writeFileSync(join(rootDir, 'dist/index.js'), '// vinext');
        writeFileSync(join(rootDir, 'dist/chunks/a.js'), '__cfniFastStaticHit()');
        writeFileSync(join(rootDir, 'src/app/page.tsx'), '');
        writeFileSync(join(rootDir, 'vite.config.ts'), 'cloudflareNextIntl({ staticNotFound: true,\n // vinextStartupWarmup: true\n vinextStartupWarmup: false })');
        for (const file of ['src/app/page.tsx', 'vite.config.ts']) utimesSync(join(rootDir, file), 1000, 1000);
        utimesSync(join(rootDir, 'dist/index.js'), 990, 990);
        expect(readProjectState(rootDir, 'dist/wrangler.json')).toEqual({ isVinext: true, isBuildOld: false, options: { vinextFastStaticHit: 'on', vinextStartupWarmup: 'off', staticNotFound: 'not in build' } });
        utimesSync(join(rootDir, 'dist/index.js'), 900, 900);
        expect(readProjectState(rootDir, 'dist/wrangler.json').isBuildOld).toBe(true);
        rmSync(rootDir, { recursive: true, force: true });
    });

    it('finds pages that read the request', () => {
        const rootDir = mkdtempSync(join(tmpdir(), 'cfni-cpu-test-unit-'));
        const write = (route: string, code: string) => {
            mkdirSync(join(rootDir, 'src/app', route), { recursive: true });
            writeFileSync(join(rootDir, 'src/app', route, 'page.tsx'), code);
        };
        write('', 'await headers()');
        write('[locale]/shop/cart', 'export default 1');
        writeFileSync(join(rootDir, 'src/app/[locale]/shop/layout.tsx'), 'await cookies()');
        write('[locale]/about', 'export default 1');
        write('errors', '({ searchParams }) => 1');
        writeFileSync(join(rootDir, 'src/app/other.tsx'), '');
        expect(['/', '/uk', '/shop/cart', '/uk/shop/cart', '/about', '/errors', '/none'].map((path) => readsRequest(rootDir, path))).toEqual([true, true, true, true, false, true, false]);
        expect(readsRequest(rootDir, '/shop')).toBe(true);
        writeFileSync(join(rootDir, 'src/app/layout.tsx'), 'await headers()');
        expect(readsRequest(rootDir, '/about')).toBe(true);
        rmSync(rootDir, { recursive: true, force: true });
    });

    it('compares two visits without ids of the request', () => {
        const html = (nonce: string, id: string, time: string) => `<script nonce="${nonce}">{"nonce":"${nonce}"}</script><i id="${id}">${time}</i>`;
        expect(withoutRequestIds(html('abc', '78871bdd-1584-8be9-5f04-7fc71bc4f4f4', '1767190000000'))).toBe(withoutRequestIds(html('xyz', '26118bee-3d66-3cfb-eaeb-39826862cd00', '1767190000999')));
        expect(withoutRequestIds('<p>1</p>')).not.toBe(withoutRequestIds('<p>2</p>'));
    });
});

describe('writeReferenceWorker', () => {
    it.each([
        ['object', 'export const other = 1; export default { fetch: (request) => new Response(new URL(request.url).pathname) };', 'app'],
        ['class', 'export default class { fetch(request) { return new Response(new URL(request.url).pathname); } }', 'new app()'],
    ])('adds the reference task to a Worker that exports an %s and removes its files', (_, code, instance) => {
        const rootDir = mkdtempSync(join(tmpdir(), 'cfni-cpu-test-unit-'));
        writeFileSync(join(rootDir, 'package.json'), '{"type":"module"}');
        writeFileSync(join(rootDir, 'index.js'), code);
        writeFileSync(join(rootDir, 'wrangler.json'), '{"name":"a","main":"index.js"}');
        const wrapper = writeReferenceWorker(rootDir, 'wrangler.json');
        const config = JSON.parse(readFileSync(join(rootDir, wrapper.config), 'utf8'));
        expect(config.name).toBe('a');
        const script = `import app from './${config.main}'; const worker = ${instance};
            for (const path of ['/page', '${REFERENCE_PATH}']) console.log(await (await worker.fetch(new Request('https://a.com' + path))).text());`;
        const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: rootDir, encoding: 'utf8' });
        expect(output).toMatch(/^\/page\n-?\d+\n$/);
        wrapper.remove();
        expect(existsSync(join(rootDir, config.main))).toBe(false);
        expect(existsSync(join(rootDir, wrapper.config))).toBe(false);
        expect(() => writeReferenceWorker(rootDir, 'index.js')).toThrow('is not a JSON file');
        rmSync(rootDir, { recursive: true, force: true });
    });
});

describe('runCpuTest', () => {
    let rootDir: string;
    const stop = vi.fn(async () => {});
    const log = vi.fn();
    const answer = (status: (page: string) => number, busy = 0) => {
        const result = (page: string) => ({ page, type: 'SSG' as const, status: status(page), cpu: page === '/' ? 8 : 1, gc: 0, waits: 0 });
        vi.mocked(startLocalWorker).mockImplementation(async () => ({
            fetchText: async () => '<loc>https://a.com/blogs/a</loc><loc>https://a.com/db</loc>',
            measureOnce: async (pages) => pages.map(result),
            measure: async (pages) => ({ results: pages.map((page) => ({ ...result(page), reference: 7, slowdown: 1 })), reference: 7, slowdown: 1, busy }),
            stop,
        }));
    };

    beforeEach(() => {
        vi.clearAllMocks();
        rootDir = mkdtempSync(join(tmpdir(), 'cfni-cpu-test-unit-'));
        mkdirSync(join(rootDir, 'dist/server'), { recursive: true });
        writeFileSync(join(rootDir, 'dist/server/wrangler.json'), '{"main":"index.js"}');
        writeFileSync(join(rootDir, 'dist/server/index.js'), 'export default {}; const route = { pattern: `/db` };');
    });
    afterEach(() => rmSync(rootDir, { recursive: true, force: true }));

    it('measures the pages of the sitemap, skips pages without an answer and stops every Worker', async () => {
        answer((page) => page === '/db' ? 0 : 200);
        const report = await runCpuTest({ rootDir, build: false, requests: 2, restarts: 2, log, markdown: 'reports/cpu.md' });
        expect(report.ready.map(({ page, count }) => [page, count])).toEqual([['/', 2], ['/blogs/a', 2], ['/x@', 2], ['/blogs/x@', 2], ['all pages', 8]]);
        expect(report.ready[0].average).toBeCloseTo(14.9, 0);
        expect(report.firstVisits).toEqual([{ page: '/', runningCopy: expect.closeTo(14.9, 1), newCopy: expect.closeTo(9.1, 1) }]);
        expect(report.cloudflare).toBeNull();
        const markdown = readFileSync(join(rootDir, 'reports/cpu.md'), 'utf8');
        expect(markdown).toContain('| Page');
        expect(markdown).toContain('- Skipped, the page did not answer on this computer');
        expect(markdown).toContain('SSG pages that take more than 10 ms then: `/`.');
        expect(log.mock.calls.join()).toContain('CPU TEST');
        expect(report.passed).toBe(false);
        expect(log.mock.calls.join()).not.toContain('was busy');
        expect(stop).toHaveBeenCalledTimes(5);
    });

    it('also measures the deployed Worker and warns about a busy computer', async () => {
        answer(() => 200, 2);
        vi.mocked(measureOnCloudflare).mockResolvedValue([{ page: '/a', status: 200, cpu: 3 }]);
        const report = await runCpuTest({ rootDir, build: false, requests: 2, restarts: 0, paths: ['/a'], url: 'https://a.com', worker: 'a', markdown: 'cpu.md', log });
        expect(measureOnCloudflare).toHaveBeenCalledWith(rootDir, 'a', 'https://a.com', ['/a', '/a'], undefined);
        expect(report.cloudflare?.[0].average).toBe(3);
        expect(readFileSync(join(rootDir, 'cpu.md'), 'utf8')).toContain('## Real times from Cloudflare');
        expect(log.mock.calls.join()).toContain('was busy during 2 visits');
    });

    it('measures the first visit of a single page', async () => {
        answer(() => 200);
        const report = await runCpuTest({ rootDir, build: false, requests: 2, restarts: 1, paths: ['/'], log });
        expect(report.firstVisits).toHaveLength(1);
        expect(stop).toHaveBeenCalledTimes(3);
    });

    it('sends 1000 requests to every path, and to the real site after a warning', async () => {
        answer(() => 200);
        vi.mocked(measureOnCloudflare).mockResolvedValue([]);
        const report = await runCpuTest({ rootDir, build: false, restarts: 0, paths: ['/a', '/b'], url: 'https://a.com', worker: 'a', log });
        expect(report.ready.map(({ count }) => count)).toEqual([1000, 1000, 2000]);
        expect(vi.mocked(measureOnCloudflare).mock.calls[0][3]).toHaveLength(2000);
        expect(log.mock.calls.join()).toContain('up to 2,000 visits go to https://a.com (2 pages x 1,000), about 5 min');
        expect(log.mock.calls.join()).toContain('Sending 2000 visits to https://a.com, about 5 min...');
        await expect(runCpuTest({ rootDir, build: false, requests: NaN })).rejects.toThrow('--requests must be a whole number');
    });

    it('explains the daily limit with numbers of the site', () => {
        const warning = formatLimitWarning('https://a.com', 37, 1000);
        expect(warning).toContain('This test can use 37% of the daily limit.');
        expect(warning).toContain('--requests=100: 3,700 visits, 3.7% of the daily limit, about 10 min');
        expect(warning).not.toContain('MORE THAN');
        expect(formatLimitWarning('https://a.com', 120, 1000)).toContain('THIS IS MORE THAN THE WHOLE DAILY LIMIT.');
        expect(formatLimitWarning('https://a.com', 120, 20)).not.toContain('--requests=');
    });

    it('shows the progress', async () => {
        answer(() => 200);
        const start = vi.mocked(startLocalWorker).getMockImplementation()!;
        vi.mocked(startLocalWorker).mockImplementation(async (...args) => {
            const worker = await start(...args);
            return { ...worker, measure: async (pages, onProgress) => { [0.05, 0.5, 0.55, 1].forEach(onProgress); return worker.measure(pages, onProgress); } };
        });
        await runCpuTest({ rootDir, build: false, requests: 1, restarts: 0, paths: ['/a'], log });
        expect(log.mock.calls.flat().filter((text) => text.includes('% done'))).toEqual([expect.stringMatching(/^50% done, about \d+ min left$/)]);
    });

    it('builds the project first', async () => {
        answer(() => 200);
        const setBuild = (build?: string) => writeFileSync(join(rootDir, 'package.json'), JSON.stringify({ scripts: { build } }));
        await expect(runCpuTest({ rootDir, log })).rejects.toThrow('has no "build" script');
        setBuild();
        await expect(buildProject(rootDir)).rejects.toThrow('has no "build" script');
        setBuild('echo broken && exit 3');
        await expect(buildProject(rootDir)).rejects.toThrow(/The build failed:[\s\S]*broken/);
        setBuild('echo built > built.txt');
        await runCpuTest({ rootDir, requests: 1, restarts: 0, paths: ['/a'], log });
        expect(existsSync(join(rootDir, 'built.txt'))).toBe(true);
        await expect(buildProject(join(rootDir, 'none'))).rejects.toThrow('has no "build" script');
    });

    it('finds SSR pages that are the same for every visit', async () => {
        answer(() => 200);
        const start = vi.mocked(startLocalWorker).getMockImplementation()!;
        let visits = 0;
        vi.mocked(startLocalWorker).mockImplementation(async (...args) => {
            const worker = await start(...args);
            return {
                ...worker,
                fetchText: async (path) => path === '/clock' ? String(++visits) : 'same',
                measure: async (pages, onProgress) => {
                    const measured = await worker.measure(pages, onProgress);
                    return { ...measured, results: measured.results.map((result) => ({ ...result, type: 'SSR' as const })) };
                },
            };
        });
        mkdirSync(join(rootDir, 'src'));
        writeFileSync(join(rootDir, 'src/a.ts'), '');
        utimesSync(join(rootDir, 'dist/server/index.js'), 1, 1);
        const report = await runCpuTest({ rootDir, build: false, restarts: 0, paths: ['/about', '/clock'], log });
        expect(report.notes).toEqual(['Your code is newer than the tested build. These results are for the old build. Run the test without --no-build.']);
        expect(report.suggestions.map(({ title }) => title)).toEqual(['Make SSG from SSR: /about']);
    });

    it('asks again when a page does not answer and excludes partial no-answer visits from averages', async () => {
        let requests = 0;
        answer((page) => page === '/' && ++requests === 1 ? 0 : 200);
        expect((await runCpuTest({ rootDir, build: false, restarts: 1, paths: ['/'], log })).firstVisits).toHaveLength(1);
        requests = 0;
        answer(() => ++requests > 1002 ? 0 : 200);
        const report = await runCpuTest({ rootDir, build: false, restarts: 1, paths: ['/'], log });
        expect(report.firstVisits).toEqual([]);
        expect(report.notes[0]).toBe('First visit not tested, the page did not answer: /');
        requests = 0;
        answer(() => ++requests === 5 ? 0 : 200);
        const partial = await runCpuTest({ rootDir, build: false, requests: 5, restarts: 0, paths: ['/'], log });
        expect(partial.notes).toContain('Excluded visits that did not answer from averages: /');
        requests = 0;
        answer(() => ++requests === 1 ? 200 : 0);
        const allFailed = await runCpuTest({ rootDir, build: false, requests: 2, restarts: 0, paths: ['/'], log });
        expect(allFailed.notes).toContain('Excluded visits that did not answer from averages: /');
    });

    it('explains a missing build and a site that does not answer', async () => {
        await expect(runCpuTest({ rootDir, build: false, config: 'none.json' })).rejects.toThrow('none.json not found');
        answer(() => 0);
        const print = vi.spyOn(console, 'log').mockImplementation(() => {});
        await expect(runCpuTest({ rootDir, build: false, paths: ['/a'] })).rejects.toThrow('No page answered.');
        print.mockRestore();
        expect(stop).toHaveBeenCalledTimes(1);
    });
});
