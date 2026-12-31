// https://developers.cloudflare.com/workers/platform/limits/ and /kv/platform/limits/ (December 2026).
const FREE_REQUESTS_PER_DAY = 100_000;
const FREE_KV_WRITES_PER_DAY = 1_000;
const SMALLER_TESTS = [100, 20];

// `wrangler tail` returns only a random part of the requests, a smaller one when they come faster.
export const REQUEST_INTERVAL_MS = 150;

const formatCount = (count: number) => count.toLocaleString('en-US');

export function formatDuration(visits: number): string {
    return `about ${Math.ceil(visits * REQUEST_INTERVAL_MS / 60_000)} min`;
}

function formatShare(visits: number): string {
    const percent = visits / FREE_REQUESTS_PER_DAY * 100;
    return `${percent.toFixed(percent < 10 ? 1 : 0)}% of the daily limit`;
}

export function formatLimitWarning(url: string, pages: number, requests: number): string {
    const visits = pages * requests;
    const smaller = SMALLER_TESTS.filter((count) => count < requests).map((count) => `  --requests=${count}: ${formatCount(pages * count)} visits, ${formatShare(pages * count)}, ${formatDuration(pages * count)}`);
    return [
        `WARNING: after the local test, up to ${formatCount(visits)} visits go to ${url} (${pages} pages x ${formatCount(requests)}), ${formatDuration(visits)}.`,
        `Workers Free allows ${formatCount(FREE_REQUESTS_PER_DAY)} requests a day for all Workers of the account together. This test can use ${formatShare(visits)}.`,
        ...(visits >= FREE_REQUESTS_PER_DAY ? ['THIS IS MORE THAN THE WHOLE DAILY LIMIT.'] : []),
        'When the limit is reached, your sites can answer with error 1027 until midnight UTC.',
        `Workers KV Free has its own limits, for example ${formatCount(FREE_KV_WRITES_PER_DAY)} writes a day. A wrong link that saves a new page can use one write on every visit.`,
        'To use less, press Ctrl+C and run the test again with:',
        ...smaller,
        `  --path=/some-page: only the pages you need, ${formatCount(requests)} visits for each`,
        'Pages sent as ready files are free and are not visited.',
    ].join('\n');
}
