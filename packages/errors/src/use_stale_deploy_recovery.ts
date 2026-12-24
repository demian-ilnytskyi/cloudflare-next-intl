'use client';

import { useEffect, useState } from 'react';
import isStaleDeployError from './is_stale_deploy_error.js';
import { extractLowercaseMessage, messageMatchesAnyPattern } from './match_error_message.js';
import isLeavingPage from './is_leaving_page.js';
import clearClientCache from './clear_client_cache.js';

/**
 * A private refinement of `isStaleDeployError`, not a second public
 * classifier — every consumer of this package still only ever calls
 * `isStaleDeployError`. Exists because ONE of its patterns needs different
 * handling than the rest, right here, and only here:
 *
 * Firefox's `Error in input stream` (an RSC stream read the browser itself
 * aborted because a navigation is already replacing this tree) is correctly
 * `isStaleDeployError`-true — same "show loading, don't report" contract as
 * a real stale deploy — but reloading FOR it, this hook's actual job, would
 * be actively wrong: it would re-fetch the page the visitor is already
 * leaving, not the one a stale deploy actually broke. So this list is
 * checked in ADDITION to `isStaleDeployError`, never instead of it, purely
 * to decide `shouldReload` below.
 */
const NO_RELOAD_PATTERNS: readonly string[] = ['error in input stream'];

function isRecoverableWithoutReload(error: unknown): boolean {
    const message = extractLowercaseMessage(error);
    return message !== null && messageMatchesAnyPattern(message, NO_RELOAD_PATTERNS);
}

const RECOVERY_RELOAD_KEY = 'stale-deploy-recovery-reloaded';
const RECOVERY_TIME_KEY = 'stale-deploy-recovery-time';
const RECOVERY_COUNT_KEY = 'stale-deploy-recovery-count';
const MAX_RECOVERY_ATTEMPTS = 2;
const BUILD_ID_KEY = 'buildId';
const BUILD_ID_SET_AT_KEY = 'buildIdSetAt';
const RECENT_BUILD_WINDOW_MS = 60_000;
// Just long enough to stop a same-tick reload storm. The early-catch script
// probes the failed asset and only reloads once it is readable, so a longer
// clock-based window would strand the visitor on the error UI while the deploy
// has already settled. `MAX_RECOVERY_ATTEMPTS` is the real loop guard.
const RELOAD_THROTTLE_MS = 1_000;

function currentBuildId(): string {
    try {
        return localStorage.getItem(BUILD_ID_KEY) ?? 'unknown';
    } catch {
        return 'unknown';
    }
}

function buildIdSetAt(): number | null {
    try {
        const raw = localStorage.getItem(BUILD_ID_SET_AT_KEY);
        return raw ? Number(raw) : null;
    } catch {
        return null;
    }
}

/**
 * True when this build id was written within the last `windowMs` — i.e. the
 * client just picked up a new deploy (via `IntlHelperScript`'s BUILD_ID
 * check).
 */
export function isRecentBuild(setAt: number | null, now: number, windowMs = RECENT_BUILD_WINDOW_MS): boolean {
    return setAt !== null && now - setAt < windowMs;
}

/**
 * Determines whether a stale deploy error should trigger a recovery reload.
 * Throttles reloads for the same build ID to once per `throttleMs` (1s) to prevent
 * rapid infinite reload loops, while ensuring fresh HTML is fetched.
 */
export function shouldRecoverFromStaleDeploy(
    error: unknown,
    buildId: string,
    marker: string | null,
    recentBuild = false,
    reloadTime: number | null = null,
    now: number = Date.now(),
    throttleMs = RELOAD_THROTTLE_MS,
    attempts = 0,
    maxAttempts = MAX_RECOVERY_ATTEMPTS,
): boolean {
    if (!isStaleDeployError(error)) return false;

    const isRecentlyReloaded = reloadTime !== null && now - reloadTime < throttleMs;
    const isSameBuildMarker = marker !== null && marker !== '' && (buildId === 'unknown' || marker === buildId);

    // Attempts are counted per build id: the 1st and 2nd page load may each
    // recover, the 3rd falls through to the error UI. A new deploy resets it.
    if (isSameBuildMarker && attempts >= maxAttempts) {
        return false;
    }

    if (isSameBuildMarker && isRecentlyReloaded && !recentBuild) {
        return false;
    }

    return true;
}

/**
 * Recovery attempts already spent on this build id. A marker from a different
 * build means the count belongs to an older deploy and starts over at 0.
 */
function currentAttempts(buildId: string, marker: string | null): number {
    if (marker === null || marker === '') return 0;
    if (buildId !== 'unknown' && marker !== buildId) return 0;
    try {
        const raw = sessionStorage.getItem(RECOVERY_COUNT_KEY);
        const parsed = raw ? Number(raw) : 0;
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch {
        return 0;
    }
}

function canRecover(error: unknown): boolean {
    if (typeof window === 'undefined') return false;
    try {
        const reloadTimeRaw = sessionStorage.getItem(RECOVERY_TIME_KEY);
        const reloadTime = reloadTimeRaw ? Number(reloadTimeRaw) : null;
        const bId = currentBuildId();
        const marker = sessionStorage.getItem(RECOVERY_RELOAD_KEY);
        const isRecent = isRecentBuild(buildIdSetAt(), Date.now());
        const isStale = isStaleDeployError(error);
        const attempts = currentAttempts(bId, marker);
        const result = shouldRecoverFromStaleDeploy(
            error,
            bId,
            marker,
            isRecent,
            reloadTime,
            Date.now(),
            RELOAD_THROTTLE_MS,
            attempts,
        );
        console.warn('[useStaleDeployRecovery]', {
            error,
            isStale,
            bId,
            marker,
            isRecent,
            reloadTime,
            attempts,
            result,
        });
        return result;
    } catch (e) {
        console.error('[useStaleDeployRecovery] Error in canRecover:', e);
        return false;
    }
}

export function performCacheBustReload(): void {
    if (typeof window === 'undefined') return;
    if (isLeavingPage()) {
        setTimeout(performCacheBustReload, 1000);
        return;
    }
    try {
        const url = new URL(window.location.href);
        url.searchParams.set('_stale_reload', String(Date.now()));
        window.location.replace(url.toString());
    } catch {
        window.location.reload();
    }
}

/**
 * One `useState` initializer's worth of work: whether THIS error should show
 * a loading state instead of the fallback UI, and — separately — whether
 * that also means scheduling the reload below.
 *
 * `error in input stream` (see `isRecoverableWithoutReload` above) is
 * ALWAYS `recovering: true`, with none of `canRecover`'s throttle/attempt
 * bookkeeping applied to it: that machinery exists to eventually let a
 * REAL, unrecoverable stale deploy fall through to the fallback UI rather
 * than looping forever, and there is no equivalent point at which it would
 * ever become correct to show that UI for a navigation the visitor already
 * triggered themselves.
 */
function evaluateRecovery(error: unknown): { recovering: boolean; shouldReload: boolean } {
    if (isRecoverableWithoutReload(error)) return { recovering: true, shouldReload: false };
    const recovering = canRecover(error);
    return { recovering, shouldReload: recovering };
}

/**
 * Detects a stale-deploy error and, once per build id (throttled to 15s), silently clears client
 * caches and reloads with cache-busting after `delayMs`. Also recognizes a
 * navigation-cancelled error (see `evaluateRecovery` above) — same "show a
 * loading state, don't report" contract, but never reloads for it. Returns
 * whether to render a loading state instead of the error UI while it waits.
 * `onRecover` runs before the reload (e.g. to clear server cookies via
 * a server action) and its rejection is ignored — cache clearing is
 * best-effort.
 */
export default function useStaleDeployRecovery(
    error: unknown,
    onRecover?: () => Promise<unknown>,
    delayMs = 1000,
): boolean {
    const [{ recovering, shouldReload }] = useState(() => evaluateRecovery(error));
    const [initialOnRecover] = useState(() => onRecover);
    const [initialDelayMs] = useState(() => delayMs);

    useEffect(() => {
        if (!shouldReload) return;

        const buildId = currentBuildId();
        const timeout = setTimeout(() => {
            let spent = 0;
            try {
                spent = currentAttempts(buildId, sessionStorage.getItem(RECOVERY_RELOAD_KEY));
            } catch { /* storage unavailable */ }
            Promise.all([initialOnRecover?.().catch(() => undefined), clearClientCache().catch(() => undefined)])
                .finally(() => {
                    try {
                        sessionStorage.setItem(RECOVERY_RELOAD_KEY, buildId);
                        sessionStorage.setItem(RECOVERY_COUNT_KEY, String(spent + 1));
                        sessionStorage.setItem(RECOVERY_TIME_KEY, String(Date.now()));
                    } catch { /* storage unavailable */ }
                    performCacheBustReload();
                });
        }, initialDelayMs);
        return () => clearTimeout(timeout);
    }, [shouldReload, initialOnRecover, initialDelayMs]);

    return recovering;
}
