

import { type LinkProps } from 'next/link.js';
import {
    forwardRef,
    Suspense,
    type ComponentProps,
    type Ref,
} from 'react';
import LocaleLinkClient from './locale_link_client.js';

type NextLinkProps = Omit<ComponentProps<'a'>, keyof LinkProps> &
    Omit<LinkProps, 'locale' | 'href' | 'prefetch' | 'onNavigate' | 'hrefLang' | 'replace' | 'scroll'>;

export type LocaleLinkProps = NextLinkProps & {
    locale: string;
};

function LocaleLinkComponent(
    params: LocaleLinkProps,
    ref: Ref<HTMLAnchorElement>
) {
    return <Suspense fallback={<a {...params} ref={ref} className={params.className + ' pointer-events-none'} />}>
        <LocaleLinkClient ref={ref} {...params} />
    </Suspense>;
}

/**
 * Client-only link component for linking to a SPECIFIC locale — e.g. a
 * language switcher. Import from `cloudflare-next-intl/LocaleLink`.
 *
 * For normal in-app navigation that should stay on the current locale, use
 * the server-side `Link` (`cloudflare-next-intl/Link`) instead — it infers
 * the locale automatically and doesn't require `"use client"`.
 *
 * Renders inside a `Suspense` boundary; falls back to a disabled `<a>`
 * (`pointer-events-none`) while resolving.
 *
 * On tap it saves the locale and refreshes the cached locale redirects that
 * lead to another one. Requires `IntlHelperScript` in the layout.
 *
 * @param locale Required. The locale to link to (e.g. `"de"`), prepended to
 *   `href` regardless of the current locale.
 *
 * @example
 * ```tsx
 * "use client";
 * import LocaleLink from "cloudflare-next-intl-intl/LocaleLink";
 *
 * <LocaleLink href="/about" locale="de">Über uns</LocaleLink> // -> "/de/about"
 * ```
 */
const LocaleLink = forwardRef(LocaleLinkComponent);

export default LocaleLink;
