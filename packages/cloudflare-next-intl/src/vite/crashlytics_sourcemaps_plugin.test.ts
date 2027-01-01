import { describe, it, expect, vi, beforeEach } from "vitest";

const spawnSyncMock = vi.fn();
vi.mock("node:child_process", () => ({
    default: { spawnSync: (...args: unknown[]) => spawnSyncMock(...args) },
    spawnSync: (...args: unknown[]) => spawnSyncMock(...args),
}));

const { crashlyticsSourceMapsPlugin } = await import("./crashlytics_sourcemaps_plugin.js");

interface PluginCtx { environment?: { name: string } }
function callCloseBundle(plugin: ReturnType<typeof crashlyticsSourceMapsPlugin>, envName = "client") {
    const fn = plugin.closeBundle as (this: PluginCtx) => void;
    fn.call({ environment: { name: envName } });
}

describe("crashlyticsSourceMapsPlugin", () => {
    beforeEach(() => {
        spawnSyncMock.mockReset();
        vi.restoreAllMocks();
        delete process.env.FIREBASE_PROJECT_ID;
        delete process.env.FIREBASE_APP_ID;
    });

    it("enables hidden sourcemaps when enabled and is a no-op when disabled", () => {
        const on = crashlyticsSourceMapsPlugin();
        expect((on.config as () => unknown)()).toEqual({ build: { sourcemap: "hidden" } });

        const off = crashlyticsSourceMapsPlugin({ enabled: false });
        expect((off.config as () => unknown)()).toBeUndefined();
        callCloseBundle(off);
        expect(spawnSyncMock).not.toHaveBeenCalled();
    });

    it("ignores non-client environments and skips when appId is missing", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const plugin = crashlyticsSourceMapsPlugin();
        callCloseBundle(plugin, "ssr");
        expect(spawnSyncMock).not.toHaveBeenCalled();

        callCloseBundle(plugin, "client");
        expect(spawnSyncMock).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("skipped: set appId"));
    });

    it("runs firebase crashlytics:sourcemap:upload with appId only or with optional projectId", () => {
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        spawnSyncMock.mockReturnValue({ status: 0, stdout: "", stderr: "" });
        const plugin = crashlyticsSourceMapsPlugin({
            projectId: "proj-1",
            appId: "app-1",
            dir: "dist/client",
            debug: true,
        });
        callCloseBundle(plugin);
        callCloseBundle(plugin); // second call is a no-op
        expect(spawnSyncMock).toHaveBeenCalledTimes(1);
        expect(spawnSyncMock).toHaveBeenCalledWith(
            "firebase",
            ["crashlytics:sourcemap:upload", "--app", "app-1", "--project", "proj-1", "--debug", "dist/client"],
            { stdio: "pipe", encoding: "utf8" },
        );
        expect(log).toHaveBeenCalledWith(expect.stringContaining("uploaded source maps"));

        spawnSyncMock.mockClear();
        callCloseBundle(crashlyticsSourceMapsPlugin({ appId: "app-only" }));
        expect(spawnSyncMock).toHaveBeenCalledWith(
            "firebase",
            ["crashlytics:sourcemap:upload", "--app", "app-only", "dist/client"],
            { stdio: "pipe", encoding: "utf8" },
        );
    });

    it("warns cleanly when upload fails or firebase CLI is missing", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        spawnSyncMock.mockReturnValue({ status: 1, stdout: "", stderr: "not logged in" });
        callCloseBundle(crashlyticsSourceMapsPlugin({ projectId: "p", appId: "a" }));
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("not logged in"));

        spawnSyncMock.mockReturnValue({ error: new Error("ENOENT"), status: null, stdout: "", stderr: "" });
        callCloseBundle(crashlyticsSourceMapsPlugin({ projectId: "p", appId: "a" }));
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("ENOENT"));

        spawnSyncMock.mockReturnValue({ status: 2, stdout: "", stderr: "" });
        callCloseBundle(crashlyticsSourceMapsPlugin({ projectId: "p", appId: "a" }));
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("exit 2"));
    });
});
