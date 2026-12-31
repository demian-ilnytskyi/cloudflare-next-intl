import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { buildProject } from './build_project.js';
import { estimateCloudflareCpu, FIRST_RENDER_CODE_FACTOR, type LocalCpu } from './cloudflare_estimate.js';
import { measureOnCloudflare } from './cloudflare_worker.js';
import { FREE_PLAN_LIMIT_MS, summarizeEstimated, summarizeMeasured, typeOf, type CpuResult, type CpuTestReport, type FirstVisit } from './cpu_report.js';
import { formatDuration, formatLimitWarning } from './daily_limit.js';
import { NO_ANSWER, startLocalWorker, type LocalWorker } from './local_worker.js';
import { readProjectState, readsRequest } from './project_state.js';
import { formatReport } from './report_text.js';
import { suggest } from './suggestions.js';
import { readWorkerCode } from './reference_worker.js';
import { groupByRoute, pickPages, readRoutePaths, readSitemapPaths, withoutRequestIds, wrongAddresses } from './request_plan.js';

export interface CpuTestOptions {
    rootDir: string;
    config?: string;
    build?: boolean;
    requests?: number;
    maxPages?: number;
    paths?: string[];
    restarts?: number;
    url?: string;
    worker?: string;
    profile?: string;
    markdown?: string;
    maxOver?: number;
    log?: (text: string) => void;
}

function repeat(templates: string[], count: number): string[] {
    return Array.from({ length: count }, (_, i) => templates[i % templates.length]);
}

function toCloudflare(results: LocalCpu[], codeFactor?: number): CpuResult[] {
    const cpu = estimateCloudflareCpu(results, codeFactor);
    return results.map(({ page, status }, i) => ({ page, status, cpu: cpu[i] }));
}

export async function runCpuTest(options: CpuTestOptions): Promise<CpuTestReport> {
    const { rootDir, config = 'dist/server/wrangler.json', build = true, requests = 1000, maxPages = Infinity, restarts = 3, maxOver = 1, log = console.log } = options;
    if (!Number.isInteger(requests) || requests < 1) throw new Error('--requests must be a whole number from 1.');
    if (build) {
        log('Building the project (npm run build)...');
        await buildProject(rootDir);
    }
    if (!existsSync(join(rootDir, config))) throw new Error(`${config} not found. Build the project first, or pass --config.`);
    const storageDirs: string[] = [];
    const notes: string[] = [];
    const newStorage = () => {
        storageDirs.push(mkdtempSync(join(tmpdir(), 'cfni-cpu-test-')));
        return storageDirs[storageDirs.length - 1];
    };
    const cleanupStorage = () => {
        for (const storageDir of storageDirs) rmSync(storageDir, { recursive: true, force: true });
    };
    process.once('exit', cleanupStorage);
    const withWorker = async <T>(storageDir: string, run: (worker: LocalWorker) => Promise<T>): Promise<T> => {
        const worker = await startLocalWorker(rootDir, config, storageDir);
        try {
            return await run(worker);
        } finally {
            await worker.stop();
        }
    };
    try {
        const storageDir = newStorage();
        const { templates, firstBuild, ready, types, samePages, busy, reference, slowdown } = await withWorker(storageDir, async (worker) => {
            const findPages = async () => {
                const sitemapPaths = readSitemapPaths(await worker.fetchText('/sitemap.xml'));
                const pages = pickPages([...new Set([...sitemapPaths, ...readRoutePaths(readWorkerCode(rootDir, config), sitemapPaths)])], maxPages);
                return [...new Set(['/', ...pages, ...wrongAddresses(pages)])];
            };
            const all = options.paths ?? await findPages();
            log(`Testing ${all.length} pages, ${requests} visits each...`);
            if (options.url && options.worker) log(`\n${formatLimitWarning(options.url, all.length, requests)}\n`);
            const findNoAnswer = (list: { page: string; status: number }[]) => list.filter((result) => result.status === NO_ANSWER).map((result) => result.page);
            const firstTry = await worker.measureOnce(all);
            const secondTry = await worker.measureOnce(findNoAnswer(firstTry));
            const first = firstTry.map((result) => secondTry.find(({ page }) => page === result.page) ?? result);
            const noAnswer = findNoAnswer(first);
            if (noAnswer.length > 0) notes.push(`Skipped, the page did not answer on this computer (maybe its database or API is not reachable): ${noAnswer.join(', ')}`);
            const answered = all.filter((template) => !noAnswer.includes(template));
            if (answered.length === 0) throw new Error('No page answered.');
            const startedAt = Date.now();
            let shown = 0;
            const { results, ...measured } = await worker.measure(repeat(answered, answered.length * requests), (done) => {
                if (done >= 1 || done < shown + 0.1) return;
                shown = done;
                log(`${Math.round(done * 100)}% done, about ${Math.ceil((Date.now() - startedAt) / done * (1 - done) / 60_000)} min left`);
            });
            const types = Object.fromEntries(results.map(({ page, type }) => [page, type]));
            const samePages: string[] = [];
            for (const page of answered.filter((path) => types[path] === 'SSR' && !readsRequest(rootDir, path))) {
                const [first, second] = [await worker.fetchText(page), await worker.fetchText(page)].map(withoutRequestIds);
                if (first !== '' && first === second) samePages.push(page);
            }
            return {
                templates: answered,
                firstBuild: toCloudflare(first.filter((result) => result.status !== NO_ANSWER).map((result) => ({ ...result, reference: measured.reference, slowdown: measured.slowdown }))),
                ready: toCloudflare(results),
                types,
                samePages,
                ...measured,
            };
        });
        const measureInNewCopy = (storage: string, pages: string[], codeFactor?: number) => withWorker(storage, async (worker) => (
            toCloudflare((await worker.measureOnce(pages)).map((result) => ({ ...result, reference, slowdown })), codeFactor)
        ));
        const newCopy: CpuResult[] = [];
        for (let i = 0; i < restarts; i++) {
            const shift = Math.floor(i * templates.length / restarts);
            newCopy.push(...await measureInNewCopy(storageDir, [...templates.slice(shift), ...templates.slice(0, shift)]));
        }
        const firstVisits: FirstVisit[] = [];
        const noFirstVisit: string[] = [];
        const heavy = restarts > 0 ? firstBuild.filter(({ cpu }) => cpu > FREE_PLAN_LIMIT_MS) : [];
        const groups = groupByRoute(heavy.map(({ page }) => page)).map(({ pages }) => heavy.filter(({ page }) => pages.includes(page)).sort((a, b) => b.cpu - a.cpu));
        if (groups.length > 0) log(`Testing the first visit after a deploy...`);
        for (const group of groups) {
            const [{ page }] = group;
            const measureFirst = async () => (await measureInNewCopy(newStorage(), [page], FIRST_RENDER_CODE_FACTOR))[0];
            let first = await measureFirst();
            if (first.status === NO_ANSWER) first = await measureFirst();
            if (first.status === NO_ANSWER) {
                noFirstVisit.push(...group.map((result) => result.page));
                continue;
            }
            // The page that was built first had a new copy too.
            const running = async (result: CpuResult) => result.page === templates[0] && templates.length > 1
                ? (await measureInNewCopy(newStorage(), [...templates.slice(1, 11), result.page])).slice(-1)[0].cpu
                : result.cpu;
            for (const result of group) firstVisits.push({ page: result.page, runningCopy: await running(result), newCopy: first.cpu });
        }
        if (noFirstVisit.length > 0) notes.push(`First visit not tested, the page did not answer: ${noFirstVisit.join(', ')}`);
        const answeredReady = ready.filter((result) => result.status !== NO_ANSWER);
        const answeredNewCopy = newCopy.filter((result) => result.status !== NO_ANSWER);
        const partialNoAnswer = [...new Set(ready.filter((result) => result.status === NO_ANSWER).map((result) => result.page))];
        if (partialNoAnswer.length > 0) notes.push(`Excluded visits that did not answer from averages: ${partialNoAnswer.join(', ')}`);
        const summary = summarizeEstimated(answeredReady.length > 0 ? answeredReady : ready, answeredNewCopy);
        const project = readProjectState(rootDir, config);
        if (!build && project.isBuildOld) notes.push('Your code is newer than the tested build. These results are for the old build. Run the test without --no-build.');
        const report: CpuTestReport = { firstVisits, ready: summary, cloudflare: null, notes, types, suggestions: suggest({ ready: summary, types, firstVisits }, project, samePages), checkedFirstVisits: restarts > 0, passed: summary[summary.length - 1].overPercent <= maxOver };
        if (busy > 0) notes.push(`The computer was busy during ${busy} visits, so the times can be a quarter off. Close other programs and run the test again.`);
        if (options.url && options.worker) {
            const pages = summary.slice(0, -1).filter((page) => typeOf(page, types) !== 'STATIC').map(({ page }) => page);
            const visits = repeat(pages, pages.length * requests);
            log(`Sending ${visits.length} visits to ${options.url}, ${formatDuration(visits.length)}...`);
            const measured = await measureOnCloudflare(rootDir, options.worker, options.url, visits, options.profile);
            report.cloudflare = summarizeMeasured(measured);
            notes.push(`The real times are from ${measured.length} of ${visits.length} visits, Cloudflare shows only a random part. Pages sent as ready files were not visited.`);
        }
        log(`\n${formatReport(report)}`);
        if (options.markdown) {
            const file = resolve(rootDir, options.markdown);
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, formatReport(report, true));
            log(`Saved to ${file}`);
        }
        return report;
    } finally {
        process.off('exit', cleanupStorage);
        cleanupStorage();
    }
}
