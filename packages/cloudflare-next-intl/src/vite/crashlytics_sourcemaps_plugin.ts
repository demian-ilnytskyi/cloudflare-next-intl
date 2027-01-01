import { spawnSync } from "node:child_process";
import type { Plugin } from "vite";

export interface CrashlyticsSourceMapsOptions {
    /** Firebase project ID (e.g. `process.env.FIREBASE_PROJECT_ID`). */
    projectId?: string;
    /** Firebase web app ID (e.g. `process.env.FIREBASE_APP_ID`). */
    appId?: string;
    /** Directory containing built client `.js.map` files. Defaults to `dist/client`. */
    dir?: string;
    /** Enable automatic sourcemap upload after production builds. Defaults to `true`. */
    enabled?: boolean;
    /** Remove `.js.map` files from `dir` after upload? Defaults to `false`. */
    debug?: boolean;
}

/**
 * Vite plugin that enables hidden browser source maps during production builds
 * and runs `firebase crashlytics:sourcemap:upload` after `dist/client` finishes
 * building. Warns and skips cleanly when Firebase CLI or credentials are missing.
 */
export function crashlyticsSourceMapsPlugin(options: CrashlyticsSourceMapsOptions = {}): Plugin {
    const enabled = options.enabled ?? true;
    const dir = options.dir ?? "dist/client";
    let uploaded = false;

    return {
        name: "cfni:crashlytics-sourcemaps",
        apply: "build",
        config() {
            if (!enabled) return;
            return {
                build: {
                    sourcemap: "hidden",
                },
            };
        },
        closeBundle() {
            if (!enabled || uploaded) return;
            if (this.environment?.name !== "client") return;
            uploaded = true;

            const appId = options.appId ?? process.env.FIREBASE_APP_ID ?? process.env.NEXT_PUBLIC_FIREBASE_APP_ID;
            if (!appId) {
                console.warn("[cfni:crashlytics-sourcemaps] skipped: set appId (or FIREBASE_APP_ID / NEXT_PUBLIC_FIREBASE_APP_ID).");
                return;
            }

            const projectId = options.projectId ?? process.env.FIREBASE_PROJECT_ID ?? process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
            const args = ["crashlytics:sourcemap:upload", "--app", appId];
            if (projectId) args.push("--project", projectId);
            if (options.debug) args.push("--debug");
            args.push(dir);

            const res = spawnSync("firebase", args, { stdio: "pipe", encoding: "utf8" });
            if (res.error || res.status !== 0) {
                const detail = res.error?.message || (res.stderr || res.stdout || "").trim().split("\n")[0];
                console.warn(`[cfni:crashlytics-sourcemaps] upload skipped (${detail || `exit ${res.status}`}).`);
                return;
            }
            console.log(`[cfni:crashlytics-sourcemaps] uploaded source maps from ${dir}.`);
        },
    };
}
