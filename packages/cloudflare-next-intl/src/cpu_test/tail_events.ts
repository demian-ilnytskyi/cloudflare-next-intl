export interface TailEvent {
    path: string;
    cpu: number;
    status: number;
}

export function parseTailEvents(output: string): TailEvent[] {
    return output.split(/^(?=\{)/m).flatMap((text) => {
        let event;
        try {
            event = JSON.parse(text);
        } catch {
            return [];
        }
        const address = event.event?.request?.url;
        if (!address) return [];
        const url = new URL(address);
        return [{ path: url.pathname + url.search, cpu: event.cpuTime, status: event.event.response?.status ?? 0 }];
    });
}
