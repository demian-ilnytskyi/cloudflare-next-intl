#!/usr/bin/env node
// Usage: cfni-cpu-test [--config=dist/server/wrangler.json] [--no-build] [--requests=1000] [--pages=20] [--path=/en --path=/blogs/x@] [--restarts=3] [--max-over=1] [--markdown=cpu.md]
//                      [--url=https://staging.example.com --worker=example-staging] [--profile=own]
// It builds the project (npm run build), then tests all paths: the sitemap, the routes of the build and wrong addresses. `@` in a path is replaced by random text in every request.
// With --url and --worker it also measures the deployed Worker (wrangler must be logged in).
// Exits with 1 when more than --max-over percent of the requests to ready pages are over 10 ms.
import { parseArgs } from 'node:util';
import { runCpuTest } from '../dist/src/cpu_test/index.js';

const { values } = parseArgs({
    options: {
        config: { type: 'string' },
        'no-build': { type: 'boolean' },
        requests: { type: 'string' },
        pages: { type: 'string' },
        path: { type: 'string', multiple: true },
        restarts: { type: 'string' },
        'max-over': { type: 'string', default: '1' },
        url: { type: 'string' },
        worker: { type: 'string' },
        profile: { type: 'string' },
        markdown: { type: 'string' },
    },
});
const number = (value) => value === undefined ? undefined : Number(value);

try {
    const report = await runCpuTest({
        rootDir: process.cwd(),
        config: values.config,
        build: !values['no-build'],
        requests: number(values.requests),
        maxPages: number(values.pages),
        paths: values.path,
        restarts: number(values.restarts),
        url: values.url,
        worker: values.worker,
        profile: values.profile,
        markdown: values.markdown,
        maxOver: Number(values['max-over']),
    });
    process.exitCode = report.passed ? 0 : 1;
} catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
}
