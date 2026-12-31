import { NEW_COPY_SHARE, spreadCpu } from './cloudflare_estimate.js';
import type { PageType } from './page_type.js';
import type { Suggestion } from './suggestions.js';

export const FREE_PLAN_LIMIT_MS = 10;

export interface CpuResult {
    page: string;
    status: number;
    cpu: number;
}

export interface CpuSummary {
    page: string;
    status: string;
    count: number;
    average: number;
    median: number;
    p99: number;
    overPercent: number;
}

export interface FirstVisit {
    page: string;
    runningCopy: number;
    newCopy: number;
}

export interface CpuTestReport {
    firstVisits: FirstVisit[];
    ready: CpuSummary[];
    cloudflare: CpuSummary[] | null;
    notes: string[];
    types: Record<string, PageType>;
    suggestions: Suggestion[];
    checkedFirstVisits: boolean;
    passed: boolean;
}

const ALL_PAGES = 'all pages';
const NO_CPU_MS = 0.05;

export function typeOf({ page, p99 }: CpuSummary, types: Record<string, PageType>): PageType {
    return p99 < NO_CPU_MS && types[page] !== '404' ? 'STATIC' : types[page];
}

interface WeightedCpu {
    cpu: number;
    weight: number;
}

// Estimated times are whole milliseconds, so many visits fit into few values.
function merge(values: WeightedCpu[]): WeightedCpu[] {
    const weights = new Map<number, number>();
    for (const { cpu, weight } of values) weights.set(cpu, (weights.get(cpu) ?? 0) + weight);
    return Array.from(weights, ([cpu, weight]) => ({ cpu, weight }));
}

function share(results: CpuResult[], weight: number, expand: (cpu: number) => number[]): WeightedCpu[] {
    return merge(results.flatMap((result) => {
        const values = expand(result.cpu);
        return merge(values.map((cpu) => ({ cpu, weight: weight / results.length / values.length })));
    }));
}

function quantile(sorted: WeightedCpu[], part: number): number {
    const target = part * sorted.reduce((sum, { weight }) => sum + weight, 0) - 1e-9;
    let sum = 0;
    return sorted.find(({ weight }) => (sum += weight) >= target)!.cpu;
}

function summarize(page: string, statuses: number[], count: number, values: WeightedCpu[]): CpuSummary {
    const sorted = [...values].sort((a, b) => a.cpu - b.cpu);
    const weight = sorted.reduce((sum, value) => sum + value.weight, 0);
    const sumOf = (list: WeightedCpu[]) => list.reduce((sum, value) => sum + value.cpu * value.weight, 0);
    return {
        page,
        status: [...new Set(statuses)].join('/'),
        count,
        average: sumOf(sorted) / weight,
        median: quantile(sorted, 0.5),
        p99: quantile(sorted, 0.99),
        overPercent: sorted.filter(({ cpu }) => cpu > FREE_PLAN_LIMIT_MS).reduce((sum, value) => sum + value.weight, 0) / weight * 100,
    };
}

function summarizePages(results: CpuResult[], getValues: (page: string, list: CpuResult[]) => WeightedCpu[]): CpuSummary[] {
    if (results.length === 0) return [];
    const all: WeightedCpu[] = [];
    const pages = [...new Set(results.map((result) => result.page))].map((page) => {
        const list = results.filter((result) => result.page === page);
        const values = getValues(page, list);
        for (const value of values) all.push(value);
        return summarize(page, list.map((result) => result.status), list.length, values);
    });
    return [...pages.sort((a, b) => b.average - a.average), summarize(ALL_PAGES, [], results.length, all)];
}

export function summarizeMeasured(results: CpuResult[]): CpuSummary[] {
    return summarizePages(results, (_, list) => share(list, list.length, (cpu) => [cpu]));
}

export function summarizeEstimated(ready: CpuResult[], newCopy: CpuResult[]): CpuSummary[] {
    return summarizePages(ready, (page, list) => {
        const first = newCopy.filter((result) => result.page === page);
        const firstWeight = first.length > 0 ? list.length * NEW_COPY_SHARE : 0;
        return [...share(list, list.length - firstWeight, spreadCpu), ...share(first, firstWeight, spreadCpu)];
    });
}
