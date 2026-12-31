import { FREE_PLAN_LIMIT_MS, typeOf, type CpuSummary, type CpuTestReport } from './cpu_report.js';
import type { PackageOption, ProjectState } from './project_state.js';
import { nameRoutes, RANDOM_MARK } from './request_plan.js';

export interface Suggestion {
    title: string;
    text: string;
}

const IMAGE_ROUTE = /\/(?:opengraph-image|twitter-image|icon|apple-icon)(?:[-/.]|$)/;

const OPTION_REASONS: Record<PackageOption, string> = {
    staticNotFound: 'It answers addresses that do not exist with a saved page. Now the page is built again for every wrong link.',
    vinextFastStaticHit: 'It sends cached SSG pages with less code.',
    vinextStartupWarmup: 'It prepares a new Worker copy before its first visit. It needs vinextFastStaticHit.',
};

export function suggest({ ready, types, firstVisits }: Pick<CpuTestReport, 'ready' | 'types' | 'firstVisits'>, { isVinext, options }: ProjectState, samePages: string[]): Suggestion[] {
    const suggestions: Suggestion[] = [];
    const pages = ready.slice(0, -1);
    const add = (title: string, text: string, isNeeded = true) => {
        if (isNeeded) suggestions.push({ title, text });
    };
    const find = (test: (page: CpuSummary, type: string) => boolean) => pages.filter((page) => test(page, typeOf(page, types))).map(({ page }) => page);
    const isUnknown = (page: string) => page.includes(RANDOM_MARK);
    const isSlow = ({ median }: CpuSummary) => median > FREE_PLAN_LIMIT_MS;

    const isUseful: Record<PackageOption, boolean> = {
        staticNotFound: find((_, type) => type === '404').length > 0,
        vinextFastStaticHit: find((_, type) => type === 'SSG').length > 0,
        vinextStartupWarmup: find((_, type) => type === 'SSG').length > 0,
    };
    const names = (Object.keys(OPTION_REASONS) as PackageOption[]).filter((name) => isVinext && isUseful[name]);
    const isOff = names.filter((name) => options[name] === 'off');
    for (const name of isOff) add(`Turn on ${name}: true in cloudflareNextIntl() in vite.config`, OPTION_REASONS[name]);

    const ssr = find((_, type) => type === 'SSR').filter((page) => !isUnknown(page));
    const simple = ssr.filter((page) => samePages.includes(page));
    add(`Make SSG from SSR: ${nameRoutes(simple)}`, 'Two visits got the same page, but it is built on every visit. If its data does not change on every visit and does not depend on the visitor, remove dynamic = "force-dynamic" from the page or add export const dynamic = "force-static".', simple.length > 0);
    const slowSsr = find((page, type) => type === 'SSR' && isSlow(page)).filter((page) => !simple.includes(page));
    add(`Make the SSR pages lighter: ${nameRoutes(slowSsr)}`, 'They are built on every visit and most visits are over the limit. Load the part that changes in the browser, then the page itself can be SSG.', slowSsr.length > 0);

    const unknown = find((page, type) => isUnknown(page.page) && (type === 'SSG' || (type === '404' && isSlow(page) && options.staticNotFound === 'on')));
    const notFoundHint = options.staticNotFound === 'on'
        ? 'Every wrong link builds a new page. If generateStaticParams returns all pages of the route, add export const dynamicParams = false; otherwise return notFound() fast.'
        : 'Every wrong link builds a new page. If generateStaticParams returns all pages of the route, add export const dynamicParams = false to it and use staticNotFound: true.';
    add(`Do not build pages for wrong links: ${nameRoutes(unknown)}`, notFoundHint, unknown.length > 0);

    const images = find((page, type) => type !== 'STATIC' && IMAGE_ROUTE.test(page.page) && (isSlow(page) || firstVisits.some((visit) => visit.page === page.page)));
    add(`Save the picture as a file: ${nameRoutes(images)}`, 'The Worker draws it, which takes a lot of CPU. If it is always the same, put a ready .png or .jpg file with the same name in its place.', images.length > 0);

    return suggestions;
}
