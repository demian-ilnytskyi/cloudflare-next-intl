declare global {
    interface Window {
        __cfniLeavingAt?: number;
    }
}

export const leavingWindowMs = 10_000;

export default function isLeavingPage(): boolean {
    return Date.now() - (window.__cfniLeavingAt ?? 0) < leavingWindowMs;
}
