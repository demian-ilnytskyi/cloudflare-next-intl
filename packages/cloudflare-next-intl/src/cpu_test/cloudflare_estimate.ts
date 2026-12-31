import type { RequestCpu } from './cpu_profile.js';
import type { PageType } from './page_type.js';

export interface LocalCpu extends RequestCpu {
    type: PageType;
    page: string;
    status: number;
    reference: number;
    slowdown: number;
}

// Fitted on 3192 requests to a real Worker, checked on two more sites (December 2026).
// CODE_FACTOR: Cloudflare ms for code that takes as long as the reference task.
// GC_FACTOR: the same for garbage collection, which is far cheaper there.
// WAIT_MS: added for every answer of KV, R2 or a fetch that the code waits for.
// FIRST_RENDER_CODE_FACTOR: code of the first render in a new Worker copy, mostly loading
// and compiling, which is cheaper there (fitted on 658 real renders of two sites).
const CODE_FACTOR = 13;
export const FIRST_RENDER_CODE_FACTOR = 8;
const GC_FACTOR = 3.2;
const WAIT_MS = 0.6;
const LONG_GC_MS = 1;

// The part of the requests that are the first ones for their page in a Worker copy.
export const NEW_COPY_SHARE = 0.2;

// The same request takes a different time on every server: a log-normal spread.
const SPREAD = 0.3;
const SPREAD_POINTS = 400;

// Other programs slow short code after a pause, which the long reference task does not show.
// Measured with different loads on three sets of pages. Work on the slow cores of a processor changes nothing.
const CALM_COMPUTER = 0.04;
const MAX_SLOWDOWN = 1.5;
export function estimateSlowdown(usedByOthers: number): number {
    return Math.min(MAX_SLOWDOWN, 1 + 0.85 * Math.max(0, usedByOthers - CALM_COMPUTER));
}

function median(values: number[]): number {
    return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

export function estimateCloudflareCpu(results: LocalCpu[], codeFactor = CODE_FACTOR): number[] {
    const usual = new Map<string, number>();
    for (const page of new Set(results.map((result) => result.page))) {
        usual.set(page, median(results.filter((result) => result.page === page).map(({ cpu, gc }) => cpu - gc)));
    }
    return results.map(({ page, cpu, gc, waits, reference, slowdown }) => {
        const code = gc > LONG_GC_MS ? Math.min(cpu - gc, usual.get(page) as number) : cpu - gc;
        // An interrupted Worker looks like a waiting one, so a busy computer adds waits.
        return Math.max(0, (codeFactor * code + GC_FACTOR * (cpu - code)) / reference / slowdown + WAIT_MS * (waits - 0.75 * (slowdown - 1)));
    });
}

// Inverse of the normal distribution (Acklam), exact enough for a spread.
function normalQuantile(p: number): number {
    if (p > 0.5) return -normalQuantile(1 - p);
    if (p < 0.02425) {
        const q = Math.sqrt(-2 * Math.log(p));
        return (((((-0.007784894002430293 * q - 0.3223964580411365) * q - 2.400758277161838) * q - 2.549732539343734) * q + 4.374664141464968) * q + 2.938163982698783)
            / ((((0.007784695709041462 * q + 0.3224671290700398) * q + 2.445134137142996) * q + 3.754408661907416) * q + 1);
    }
    const q = p - 0.5;
    const r = q * q;
    return (((((-39.69683028665376 * r + 220.9460984245205) * r - 275.9285104469687) * r + 138.357751867269) * r - 30.66479806614716) * r + 2.506628277459239) * q
        / (((((-54.47609879822406 * r + 161.5858368580409) * r - 155.6989798598866) * r + 66.80131188771972) * r - 13.28068155288572) * r + 1);
}

const SPREAD_FACTORS = Array.from({ length: SPREAD_POINTS }, (_, i) => Math.exp(SPREAD * normalQuantile((i + 0.5) / SPREAD_POINTS) - SPREAD * SPREAD / 2));

// Cloudflare reports whole milliseconds.
export function spreadCpu(cpu: number): number[] {
    return SPREAD_FACTORS.map((factor) => Math.round(cpu * factor));
}
