import { FREE_PLAN_LIMIT_MS, typeOf, type CpuSummary, type CpuTestReport, type FirstVisit } from './cpu_report.js';
import { PAGE_TYPES, type PageType } from './page_type.js';
import { groupByRoute, nameRoutes, RANDOM_MARK } from './request_plan.js';

const SOMETIMES_SLOW_PERCENT = 5;
const RESULTS = ['TOO SLOW', 'SOMETIMES SLOW', 'OK'];
const HEADER = ['Page', 'Type', 'Result', 'Usual visit', 'Slowest 1%', `Over ${FREE_PLAN_LIMIT_MS} ms`, 'When not cached'];

const formatMs = (cpu: number) => cpu < 0.5 ? 'under 1 ms' : `${cpu.toFixed(0)} ms`;

function formatPercent(percent: number): string {
    if (percent === 0) return '0%';
    if (percent >= 10) return `${percent.toFixed(0)}%`;
    if (percent >= 0.1) return `${percent.toFixed(1)}%`;
    const decimals = Math.min(6, Math.max(2, -Math.floor(Math.log10(percent)) + 1));
    return `${percent.toFixed(decimals).replace(/0+$/, '').replace(/\.$/, '')}%`;
}

function resultOf({ median, overPercent }: CpuSummary): string {
    if (median > FREE_PLAN_LIMIT_MS) return 'TOO SLOW';
    return overPercent > SOMETIMES_SLOW_PERCENT ? 'SOMETIMES SLOW' : 'OK';
}

function formatFirstVisit(visits: FirstVisit[]): string {
    if (visits.length === 0) return `under ${FREE_PLAN_LIMIT_MS} ms`;
    const times = visits.flatMap(({ runningCopy, newCopy }) => [runningCopy, newCopy]);
    return `${Math.min(...times).toFixed(0)}-${Math.max(...times).toFixed(0)} ms`;
}

function toRow(name: string, type: string, summary: CpuSummary, firstVisit: string): string[] {
    if (type === 'STATIC') return [name, type, 'OK', '0 ms', '0 ms', '0%', '0 ms'];
    return [name, type, resultOf(summary), formatMs(summary.median), formatMs(summary.p99), formatPercent(summary.overPercent), firstVisit];
}

function formatTable([header, ...rows]: string[][], markdown: boolean): string {
    const cells = markdown ? [header, ...rows.map(([name, ...rest]) => [`\`${name}\``, ...rest])] : [header, ...rows];
    const widths = header.map((_, column) => Math.max(...cells.map((row) => row[column].length)));
    const lines = cells.map((row) => row.map((cell, column) => cell.padEnd(widths[column])));
    const line = widths.map((width) => '-'.repeat(width));
    return [lines[0], line, ...lines.slice(1)].map((row) => markdown ? `| ${row.join(' | ')} |` : row.join('   ').trimEnd()).join('\n');
}

function formatPages(summaries: CpuSummary[], report: CpuTestReport, getFirstVisit: (pages: string[]) => string, markdown: boolean): string {
    const pages = summaries.slice(0, -1);
    // The numbers of the heaviest page, so a group never hides a slow one.
    const rows = groupByRoute(pages.map(({ page }) => page)).map((group) => {
        const list = pages.filter(({ page }) => group.pages.includes(page));
        const [worst] = [...list].sort((a, b) => RESULTS.indexOf(resultOf(a)) - RESULTS.indexOf(resultOf(b)) || b.overPercent - a.overPercent || b.median - a.median);
        const name = list.length > 1 ? `${group.name} (${list.length} pages)` : group.name;
        const type = [...new Set(list.map((summary) => typeOf(summary, report.types)))].join('/');
        return { worst, row: toRow(name, type, worst, getFirstVisit(group.pages)) };
    });
    rows.sort((a, b) => RESULTS.indexOf(resultOf(a.worst)) - RESULTS.indexOf(resultOf(b.worst)) || b.worst.median - a.worst.median);
    return formatTable([HEADER, ...rows.map(({ row }) => row)], markdown);
}

export function formatReport(report: CpuTestReport, markdown = false): string {
    const { firstVisits, ready, cloudflare, notes, passed, checkedFirstVisits, suggestions, types } = report;
    const all = ready[ready.length - 1];
    const heading = (text: string) => markdown ? `## ${text}` : text.toUpperCase();
    const list = (lines: string[]) => lines.map((line) => `- ${line}`).join('\n');
    const getFirstVisit = (pages: string[]) => checkedFirstVisits ? formatFirstVisit(firstVisits.filter(({ page }) => pages.includes(page))) : 'not tested';
    const usedTypes = new Set(ready.slice(0, -1).map((summary) => typeOf(summary, report.types)));
    const name = (pages: string[]) => markdown ? nameRoutes(pages).replace(/[^,\s]+/g, '`$&`') : nameRoutes(pages);
    const firstPages = firstVisits.map(({ page }) => page);
    const notCached = firstPages.filter((page) => types[page] === 'SSG' && !page.includes(RANDOM_MARK));
    const otherFirst = firstPages.filter((page) => types[page] !== 'SSG');
    const errors = ready.filter(({ status }) => status.split('/').some((code) => Number(code) >= 500 || code === '0'));
    const problems = [
        ...errors.map(({ page, status }) => `${page} answered with an error (${status.replace(/\b0\b/, 'no answer')}), so its time can be wrong.`),
        ...notes,
    ];
    return [
        markdown ? '# CPU test' : 'CPU TEST',
        `${markdown ? '**' : ''}${passed ? 'GOOD' : 'BAD'}: ${formatPercent(all.overPercent)} of visits need more than ${FREE_PLAN_LIMIT_MS} ms, the limit of Workers Free.${markdown ? '**' : ''}`,
        ...(notCached.length > 0 ? [`Not in this number: visits when an SSG page is not cached, so the Worker builds it. This is the first visit after a deploy, and a visit after the cache time of the page ends (for example 1 hour). SSG pages that take more than ${FREE_PLAN_LIMIT_MS} ms then: ${name(notCached)}.`] : []),
        ...(otherFirst.length > 0 ? [`Also not in this number: the first visit after a deploy of ${name(otherFirst)}.`] : []),
        `Tested: ${ready.length - 1} pages, ${all.count} visits. Times are estimated for Cloudflare.`,
        heading('What to improve'),
        suggestions.length === 0 ? 'Nothing found.' : suggestions.map(({ title, text }, i) => `${i + 1}. ${markdown ? `**${title.replace(/\*/g, '\\*')}**` : title}\n   ${text}`).join('\n'),
        heading('Pages'),
        formatPages(ready, report, getFirstVisit, markdown),
        ...(cloudflare && cloudflare.length > 0 ? [heading('Real times from Cloudflare'), formatPages(cloudflare, report, () => '-', markdown)] : []),
        ...(problems.length > 0 ? [heading('Please note'), list(problems)] : []),
        heading('How to read it'),
        list([
            'Usual visit: half of the visits are faster than this.',
            'Slowest 1%: 1 of 100 visits is slower than this.',
            `Over ${FREE_PLAN_LIMIT_MS} ms: how many visits are over the limit. Cloudflare can stop them with an error.`,
            'When not cached: a visit when the page is not saved yet or its cache time ended, from the fastest to the slowest case. Other visits get the saved page. For other types it is the first visit after a deploy.',
            ...(Object.keys(PAGE_TYPES) as PageType[]).filter((type) => usedTypes.has(type)).map((type) => `Type ${type}: ${PAGE_TYPES[type]}`),
            `Result: TOO SLOW - most visits are over the limit. SOMETIMES SLOW - more than ${SOMETIMES_SLOW_PERCENT}% are. OK - the rest.`,
            'A row with several pages shows the numbers of its slowest page.',
            '(unknown) is an address that does not exist, for example a mistyped link. Every visit asks for a new address, so an SSG page there is never cached.',
        ]),
        ...(markdown ? ['<details>\n<summary>Every page</summary>', formatTable([HEADER, ...ready.slice(0, -1).map((summary) => toRow(summary.page, typeOf(summary, report.types), summary, getFirstVisit([summary.page])))], true), '</details>'] : []),
    ].join('\n\n') + '\n';
}
