"use client";

import {
    forwardRef,
    useEffect,
    useState,
    type Ref,
} from 'react';
import config from '../../config/intl_config.js';
import usePathname from '../hooks/use_path_name.js';
import { localeCookieName } from '../../config/cookie_key.js';
import setCookie from '../functions/set_cookie.js';
import { forgetRedirect, getStaleRedirects, isOtherLocaleUrl } from '../../general/locale_redirects.js';
import reportIntlError from '../../general/report_intl_error.js';
import { useSearchParams } from 'next/navigation.js';
import type { LocaleLinkProps } from './locale_link.js';


function ClientLocaleLinkComponent(
    {
        locale,
        className,
        ...rest
    }: LocaleLinkProps,
    ref: Ref<HTMLAnchorElement>
) {
    const pathname = usePathname();
    const searchParams = useSearchParams();

    const [hash, setHash] = useState('');
    useEffect(() => {
        setHash(window.location.hash);
    }, [pathname, searchParams]);

    const isDefaultLocale = locale === config.defaultLocale;
    const localePrefix = isDefaultLocale ? '' : `/${locale}`;
    const search = searchParams.toString();

    // Fix for the root path to avoid a trailing slash like `/fr/`
    const newPathname = pathname === '/' && (localePrefix) ? '' : pathname;

    const href = `${localePrefix}${newPathname}${search ? `?${search}` : ''}${hash}`;

    async function handleNavigate(e: React.MouseEvent<HTMLAnchorElement, MouseEvent>) {
        e.preventDefault();
        const saveLocale = () => setCookie({ name: localeCookieName, value: locale });
        saveLocale();
        const urls = new Set(getStaleRedirects(locale));
        if (isDefaultLocale) urls.add(href.replace(/#.*$/, ''));
        if (urls.size > 0) {
            try {
                const signal = AbortSignal.timeout(3000);
                const results = await Promise.allSettled([...urls].map(async (url) => {
                    // A background request from the old page can switch the
                    // locale cookie back while this one is in flight.
                    for (let attempt = 0; attempt < 2; attempt++) {
                        const response = await fetch(url, { cache: 'reload', signal });
                        await response.text();
                        if (!response.redirected || !isOtherLocaleUrl(response.url, locale, config.locales)) {
                            forgetRedirect(url);
                            return;
                        }
                        saveLocale();
                    }
                }));
                for (const result of results) {
                    if (result.status === 'rejected') reportIntlError(result.reason, 'LocaleLink');
                }
            } catch (error) {
                reportIntlError(error, 'LocaleLink');
            }
            saveLocale();
        }
        window.location.replace(href);
    };

    return <a
        ref={ref}
        hrefLang={locale}
        className={className}
        {...rest}
        href={href}
        onClick={handleNavigate}
    />;
}

const LocaleLinkClient = forwardRef(ClientLocaleLinkComponent);

export default LocaleLinkClient;
