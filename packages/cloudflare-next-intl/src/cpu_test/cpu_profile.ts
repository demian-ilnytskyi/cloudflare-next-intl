export interface CpuProfile {
    startTime: number;
    nodes: { id: number; callFrame: { functionName: string } }[];
    samples: number[];
    timeDeltas: number[];
}

export interface RequestWindow {
    start: number;
    end: number;
}

export interface RequestCpu {
    cpu: number;
    gc: number;
    waits: number;
}

const GARBAGE_COLLECTOR = '(garbage collector)';
const NOT_CPU = new Set(['(idle)', '(root)']);
const OFFSET_STEP_MS = 0.1;

// V8 takes no samples while the Worker waits, so the first delta after a pause
// contains the whole pause. Such a sample counts as one normal interval.
function readSamples(profile: CpuProfile): { time: number; cpu: number; work: string; paused: boolean }[] {
    const names = new Map(profile.nodes.map((node) => [node.id, node.callFrame.functionName]));
    const active = profile.timeDeltas.filter((delta) => delta > 0).sort((a, b) => a - b);
    const interval = active[Math.floor(active.length / 4)] ?? 0;
    let time = profile.startTime;
    return profile.samples.flatMap((id, i) => {
        const delta = profile.timeDeltas[i];
        time += delta;
        const work = names.get(id) || '(anonymous)';
        if (NOT_CPU.has(work)) return [];
        const paused = delta > interval * 3;
        return [{ time: time / 1000, work, paused, cpu: (paused ? interval : Math.max(delta, 0)) / 1000 }];
    });
}

// The profiler and Node.js use different clocks. The right offset is the one
// that puts the most samples inside the requests and not between them.
function findOffset(samples: { time: number }[], windows: RequestWindow[], from: number, to: number): number {
    let first = from;
    let last = from;
    let bestCount = -1;
    for (let offset = from; offset <= to; offset += OFFSET_STEP_MS) {
        let count = 0;
        let w = 0;
        for (const { time } of samples) {
            while (w < windows.length && windows[w].end + offset < time) w++;
            if (w === windows.length) break;
            if (windows[w].start + offset <= time) count++;
        }
        if (count > bestCount) {
            first = offset;
            bestCount = count;
        }
        if (count === bestCount) last = offset;
    }
    return (first + last) / 2;
}

export function splitCpuByRequest(profile: CpuProfile, windows: RequestWindow[], startSentAt: number, startedAt: number): RequestCpu[] {
    const samples = readSamples(profile);
    const start = profile.startTime / 1000;
    const offset = findOffset(samples, windows, start - startedAt, start - startSentAt);
    const works = windows.map(() => new Map<string, number>());
    const waits = windows.map(() => 0);
    let w = -1;
    for (const { time, cpu, work, paused } of samples) {
        while (w + 1 < windows.length && windows[w + 1].start + offset <= time) w++;
        if (w >= 0 && paused && works[w].size > 0 && time <= windows[w].end + offset) waits[w]++;
        if (w >= 0) works[w].set(work, (works[w].get(work) ?? 0) + cpu);
    }
    return works.map((work, i) => ({ cpu: [...work.values()].reduce((sum, value) => sum + value, 0), gc: work.get(GARBAGE_COLLECTOR) ?? 0, waits: waits[i] }));
}
