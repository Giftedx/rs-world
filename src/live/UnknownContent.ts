import { TypeLoader } from "../rs/config/TypeLoader";

// The server can run newer content than the loaded cache, so it can send ids that the cache does not hold. The live
// code draws without them. What enters the live state is checked once, as it comes in, not in every cycle and frame.
export type ContentKind = "seq" | "npc" | "spotanim" | "obj" | "loc";

// "None" in the protocol's 16-bit ids.
const NO_ID = 65535;

const unknownIds: Record<ContentKind, Set<number>> = {
    seq: new Set(),
    npc: new Set(),
    spotanim: new Set(),
    obj: new Set(),
    loc: new Set(),
};
const faults: Set<string> = new Set();

// Whether the cache holds a type with this id. The console gets one line for each id that it does not hold.
export function isKnown(kind: ContentKind, loader: TypeLoader<unknown>, id: number): boolean {
    if (id >= 0 && id < loader.getCount()) {
        return true;
    }
    if (id >= 0 && id !== NO_ID && !unknownIds[kind].has(id)) {
        unknownIds[kind].add(id);
        console.warn(`Drawing without ${kind} ${id}, which this game cache does not hold`);
    }
    return false;
}

// A step that failed for one entity or record; the rest go on. The same fault comes back in every cycle or frame, so
// the console gets it once.
export function reportFault(step: string, error: unknown): void {
    const fault = `${step}: ${error}`;
    if (faults.has(fault)) {
        return;
    }
    faults.add(fault);
    console.error(`Live view skipped a failed step, ${fault}`, error);
}
