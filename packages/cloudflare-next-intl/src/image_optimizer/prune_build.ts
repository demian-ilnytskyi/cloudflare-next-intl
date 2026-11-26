import { existsSync, readdirSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";

export interface PruneResult {
    prunedFiles: string[];
    bytesSaved: number;
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Removes unoptimized image files from target build output directories (e.g. `dist/client`),
 * cleaning up any parent directories that become empty.
 * Never deletes files in source directories (only operates within the given outDirs).
 */
export function pruneBuildOutput(
    outDirs: string[],
    prunableRelativePaths: string[],
): PruneResult {
    const prunedFiles: string[] = [];
    let bytesSaved = 0;

    for (const outDir of outDirs) {
        if (!existsSync(outDir)) continue;

        const mediaDirs = [
            path.resolve(outDir, "_next/static/media"),
            path.resolve(outDir, "_vinext/static/media"),
        ].filter((d) => existsSync(d));

        for (const relPath of prunableRelativePaths) {
            const cleanRel = relPath.replace(/^\/+/, "");
            const fullPath = path.resolve(outDir, cleanRel);

            // Safety guard: ensure the target is strictly inside outDir
            if (!fullPath.startsWith(outDir)) continue;

            if (existsSync(fullPath)) {
                const st = statSync(fullPath);
                if (st.isFile()) {
                    bytesSaved += st.size;
                    unlinkSync(fullPath);
                    prunedFiles.push(fullPath);

                    // Clean up empty parent directories up to outDir
                    let parent = path.dirname(fullPath);
                    while (parent !== outDir && parent.startsWith(outDir)) {
                        const remaining = readdirSync(parent);
                        if (remaining.length === 0) {
                            rmdirSync(parent);
                            parent = path.dirname(parent);
                        } else {
                            break;
                        }
                    }
                }
            }

            // Also prune matching hashed asset copies in _next/static/media (e.g. footer.e9d7ddcd.png)
            if (mediaDirs.length > 0) {
                const base = path.basename(cleanRel);
                const ext = path.extname(base);
                const stem = base.slice(0, base.length - ext.length);
                const hashedPattern = new RegExp(`^${escapeRegExp(stem)}\\.[a-f0-9]+${escapeRegExp(ext)}$`, "i");

                for (const mediaDir of mediaDirs) {
                    const entries = readdirSync(mediaDir);
                    for (const entry of entries) {
                        if (hashedPattern.test(entry)) {
                            const mediaFile = path.join(mediaDir, entry);
                            const st = statSync(mediaFile);
                            if (st.isFile()) {
                                bytesSaved += st.size;
                                unlinkSync(mediaFile);
                                prunedFiles.push(mediaFile);
                            }
                        }
                    }
                }
            }
        }
    }

    return { prunedFiles, bytesSaved };
}

