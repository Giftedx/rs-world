// Unit tests for a server with newer content than the loaded cache: an id that the cache does not hold is drawn without,
// nothing throws, a step that fails for one entity leaves the others running, and the console gets each of them once.
import { Camera } from "../mapviewer/Camera";
import { CacheInfo } from "../rs/cache/CacheInfo";
import { DatTypeLoader, IndexedDatTypeLoader } from "../rs/config/TypeLoader";
import { LocType } from "../rs/config/loctype/LocType";
import { NpcModelLoader } from "../rs/config/npctype/NpcModelLoader";
import { NpcType } from "../rs/config/npctype/NpcType";
import { ObjType } from "../rs/config/objtype/ObjType";
import { SeqType } from "../rs/config/seqtype/SeqType";
import { SpotAnimType } from "../rs/config/spotanimtype/SpotAnimType";
import { ByteBuffer } from "../rs/io/ByteBuffer";
import { LiveEntityRenderer } from "./LiveEntityRenderer";
import { LiveWorld } from "./LiveWorld";
import { WorldState, getLocKey, getTileKey } from "./WorldState";
import { FeedEntity, ZoneRecord } from "./protocol";

const CACHE: CacheInfo = {
    name: "rs-sdk-289",
    game: "runescape",
    environment: "live",
    revision: 289,
    timestamp: "2026-10-23T00:00:00.000Z",
    size: 0,
};

// The cache's own loaders: a dat loader (seqs, spotanims) returns undefined for an id past its end, an indexed one (npcs,
// objs, locs) an empty type.
function indexed(type: any, ...encoded: number[][]): any {
    const offsets = new Int32Array(encoded.length);
    let end = 0;
    encoded.forEach((bytes, i) => {
        offsets[i] = end;
        end += bytes.length;
    });
    const data = new ByteBuffer(Int8Array.from(encoded.flat()));
    return new IndexedDatTypeLoader(type, CACHE, encoded.length, data, offsets);
}

const text = (s: string) => [...s].map((ch) => ch.charCodeAt(0)).concat(10);

const READY = 0;
const WALK = 1;
const ATTACK = 2;

const seqs: any = new DatTypeLoader(
    [READY, WALK, ATTACK].map((id) => {
        const seq = new SeqType(id, CACHE);
        seq.frameIds = [0, 1];
        seq.frameLengths = [5, 5];
        return seq;
    }),
);
const spot = new SpotAnimType(0, CACHE);
spot.modelId = 1;
spot.sequenceId = ATTACK;
const spots = new DatTypeLoader([spot]);
// Type 0: one model, a name, the ready and the walk anim.
const npcs = indexed(NpcType, [1, 1, 0, 5, 2, ...text("Goblin"), 13, 0, READY, 14, 0, WALK, 0]);
const objs = indexed(ObjType, [1, 0, 7, 2, ...text("Bones"), 0]);
const locs = indexed(LocType, [0]);
const NPC = 0;
const BONES = 0;
const LOC = 0;

function createWorld(): LiveWorld {
    return new LiveWorld(npcs, seqs, { load: () => undefined } as any, spots, {} as any);
}

let serverTick = 0;

// One tick, then the client cycles until the next.
function tick(world: LiveWorld, records: { p?: FeedEntity[]; n?: FeedEntity[] }): void {
    world.applyTick({ t: "tick", k: ++serverTick, ms: 600, ...records });
    for (let i = 0; i < 40; i++) {
        world.cycle();
    }
}

// An appearance block with one worn obj, every stance anim the same, and the name "a".
function appearance(stance: number, obj: number): string {
    const short = (value: number) => [value >> 8, value & 0xff];
    const parts = [0, 0, 0, ...short(0x200 + obj), 0, 0, 0, 0, 0, 0, 0, 0];
    const anims = Array(7).fill(short(stance)).flat();
    const bytes = [0, 0, ...parts, 0, 0, 0, 0, 0, ...anims, 0, 0, 0, 0, 0, 0, 0, 1, 3, 0, 0];
    return btoa(String.fromCharCode(...bytes));
}

let warn: jest.SpyInstance;
let error: jest.SpyInstance;
beforeEach(() => {
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    error = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
    warn.mockRestore();
    error.mockRestore();
});

const logged = (spy: jest.SpyInstance, part: string) =>
    spy.mock.calls.filter((args) => String(args[0]).includes(part)).length;

test("an npc walks on without an anim that the cache does not hold", () => {
    const world = createWorld();
    tick(world, { n: [{ i: 7, f: 1, t: NPC, x: 3200, z: 3200, l: 0, an: [9001, 0] }] });
    const npc = world.npcs.get(7)!;
    expect(npc.primaryAnim).toBe(-1);
    expect(npc.secondaryAnim).toBe(READY);

    // The same anim again, while it takes a step.
    tick(world, { n: [{ i: 7, m: [4], an: [9001, 0] }] });
    expect(npc.x).toBe(3201 * 128 + 64);
    expect(npc.primaryAnim).toBe(-1);

    // An anim that the cache holds still plays, and one that it does not hold ends it.
    world.applyTick({ t: "tick", k: ++serverTick, ms: 600, n: [{ i: 7, an: [ATTACK, 0] }] });
    world.cycle();
    expect(npc.primaryAnim).toBe(ATTACK);
    world.applyTick({ t: "tick", k: ++serverTick, ms: 600, n: [{ i: 7, an: [9001, 0] }] });
    world.cycle();
    expect(npc.primaryAnim).toBe(-1);
    expect(error).not.toHaveBeenCalled();
});

test("a forced move plays out without an anim that the cache does not hold", () => {
    const world = createWorld();
    tick(world, { n: [{ i: 7, f: 1, t: NPC, x: 3200, z: 3200, l: 0 }] });
    tick(world, { n: [{ i: 7, an: [9002, 0], em: [3200, 3200, 3202, 3200, 5, 20, 1] }] });
    expect(world.npcs.get(7)!.x).toBe(3202 * 128 + 64);
    expect(world.npcs.get(7)!.primaryAnim).toBe(-1);
    expect(error).not.toHaveBeenCalled();
});

test("a player with a stance that the cache does not hold stands and walks unanimated", () => {
    const world = createWorld();
    tick(world, { p: [{ i: 1, f: 1, x: 3200, z: 3200, l: 0, ap: appearance(9003, BONES) }] });
    const player = world.players.get(1)!;
    expect(player.getName()).toBe("A");
    expect([player.readyanim, player.walkanim, player.runanim]).toEqual([-1, -1, -1]);
    expect(player.secondaryAnim).toBe(-1);
    tick(world, { p: [{ i: 1, m: [4, 4] }] });
    expect(player.x).toBe(3202 * 128 + 64);
    expect(player.secondaryAnim).toBe(-1);
    expect(error).not.toHaveBeenCalled();
});

test("a spotanim that the cache does not hold is dropped", () => {
    const world = createWorld();
    world.applyTick({
        t: "tick",
        k: ++serverTick,
        ms: 600,
        n: [
            { i: 7, f: 1, t: NPC, x: 3200, z: 3200, l: 0, sp: [9004, 100, 0] },
            { i: 8, f: 1, t: NPC, x: 3201, z: 3200, l: 0, sp: [0, 100, 0] },
        ],
    });
    world.cycle();
    expect(world.npcs.get(7)!.spotanimId).toBe(-1);
    expect(world.npcs.get(8)!.spotanimId).toBe(0);
    expect(error).not.toHaveBeenCalled();
});

test("an npc type that the cache does not hold is hidden, and still moves and can be faced", () => {
    const world = createWorld();
    tick(world, {
        p: [{ i: 1, f: 1, x: 3200, z: 3195, l: 0, fe: 9 }],
        n: [{ i: 9, f: 1, t: 9005, x: 3200, z: 3200, l: 0 }],
    });
    const npc = world.npcs.get(9)!;
    expect(npc.npcType.id).toBe(9005);
    expect(npc.visibleType).toBeUndefined();
    // Direction 6 is south.
    tick(world, { n: [{ i: 9, m: [6] }] });
    expect(npc.z).toBe(3199 * 128 + 64);
    // The player looks north at it (1024, which the client's own rounding makes 1023).
    expect(world.players.get(1)!.yaw).toBe(1023);
    expect(error).not.toHaveBeenCalled();
});

test("the model loader has no model for a type that the cache does not hold", () => {
    const loader = new NpcModelLoader(
        npcs,
        {} as any,
        {} as any,
        seqs,
        {} as any,
        undefined,
        {} as any,
    );
    expect(loader.getModel(npcs.load(9006), -1, -1)).toBeUndefined();
});

test("an entity whose step fails leaves the others running, and the console gets the fault once", () => {
    const world = createWorld();
    tick(world, {
        p: [{ i: 1, f: 1, x: 3200, z: 3200, l: 0, ap: appearance(READY, BONES) }],
        n: [
            { i: 7, f: 1, t: NPC, x: 3200, z: 3200, l: 0 },
            { i: 8, f: 1, t: NPC, x: 3210, z: 3200, l: 0 },
        ],
    });
    Object.defineProperty(world.npcs.get(7), "exactMoveEnd", {
        get() {
            throw new Error("broken npc");
        },
    });
    tick(world, {
        p: [{ i: 1, m: [4] }],
        n: [
            { i: 7, m: [4] },
            { i: 8, m: [4] },
        ],
    });
    expect(world.players.get(1)!.x).toBe(3201 * 128 + 64);
    expect(world.npcs.get(7)!.x).toBe(3200 * 128 + 64);
    expect(world.npcs.get(8)!.x).toBe(3211 * 128 + 64);
    expect(logged(error, "broken npc")).toBe(1);
});

test("a record that can not be read leaves the rest of the tick applied", () => {
    const world = createWorld();
    tick(world, {
        p: [
            { i: 1, f: 1, x: 3200, z: 3200, l: 0, ap: "not base64!" },
            { i: 2, f: 1, x: 3205, z: 3200, l: 0, ap: appearance(READY, BONES) },
        ],
        n: [{ i: 7, f: 1, t: NPC, x: 3200, z: 3200, l: 0 }],
    });
    expect(world.players.get(2)!.getName()).toBe("A");
    expect(world.npcs.has(7)).toBe(true);
    expect(logged(error, "player record")).toBe(1);
});

test("the console gets each id that the cache does not hold once", () => {
    const world = createWorld();
    const other = createWorld();
    tick(world, { n: [{ i: 7, f: 1, t: NPC, x: 3200, z: 3200, l: 0, an: [9010, 0] }] });
    tick(world, { n: [{ i: 7, an: [9010, 0] }] });
    tick(other, { n: [{ i: 7, f: 1, t: NPC, x: 3200, z: 3200, l: 0, an: [9010, 0] }] });
    tick(other, { n: [{ i: 7, an: [9011, 0] }] });
    expect(logged(warn, "seq 9010,")).toBe(1);
    expect(logged(warn, "seq 9011,")).toBe(1);
    // 65535 and -1 mean no anim: there is nothing to say about them.
    tick(world, { n: [{ i: 7, an: [65535, 0], sp: [65535, 0, 0] }] });
    tick(world, { n: [{ i: 7, an: [-1, 0] }] });
    expect(warn).toHaveBeenCalledTimes(2);
});

// 64 x 64 tiles at (3200, 3200).
const AREA: ZoneRecord = { e: "za", x: 3200, z: 3200, w: 64, h: 64 };

test("a zone record with content that the cache does not hold leaves the rest of the tick applied", () => {
    const state = new WorldState(locs, seqs, {} as any, spots);
    const feed = state.newFeedId();
    state.apply(feed, 1, createWorld(), [
        AREA,
        { e: "la", x: 3201, z: 3200, l: 0, id: 9007, s: 10, r: 0 },
        { e: "an", x: 3202, z: 3200, l: 0, s: 10, r: 0, q: 9008 },
        { e: "ma", x: 3203, z: 3200, l: 0, id: 9009, h: 0, d: 0 },
        // prettier-ignore
        { e: "pj", x: 3204, z: 3200, l: 0, dx: 3205, dz: 3200, tg: 0, id: 9009, sh: 1, dh: 1, sd: 0, ed: 9, pk: 0, ar: 0 },
        null as any,
        { e: "la", x: 3206, z: 3200, l: 0, id: LOC, s: 10, r: 0 },
        { e: "oa", x: 3207, z: 3200, l: 0, id: BONES, n: 1 },
    ]);
    // It takes the place of the loc that the map square holds there, with no anim of its own.
    const unknown = state.locs.get(getLocKey(3201, 3200, 0, 2))!;
    expect([unknown.id, unknown.seq]).toEqual([9007, undefined]);
    // An anim that can not play leaves the map square's loc alone.
    expect(state.locs.has(getLocKey(3202, 3200, 0, 2))).toBe(false);
    expect(state.mapAnims[0].seq).toBeUndefined();
    expect(state.projectiles[0].seq).toBeUndefined();
    expect(state.locs.get(getLocKey(3206, 3200, 0, 2))!.id).toBe(LOC);
    expect(state.objTiles.has(getTileKey(3207, 3200, 0))).toBe(true);
    state.update();
    expect(logged(warn, "loc 9007,")).toBe(1);
    expect(logged(warn, "seq 9008,")).toBe(1);
    expect(logged(warn, "spotanim 9009,")).toBe(1);
    expect(logged(error, "zone record")).toBe(1);
});

function createRenderer(world: LiveWorld) {
    const asked: string[] = [];
    const workerPool = {
        queueEntityAnim: (request: { key: string }) => {
            asked.push(request.key);
            return new Promise(() => {});
        },
    } as any;
    const app = { createTexture2D: () => ({ data() {}, delete() {} }) } as any;
    // Every map square is loaded and flat.
    const square = { heightMapData: true, getTileRenderFlag: () => 0, getHeightInterp: () => 0 };
    const mapManager = { getMap: () => square, mapSquares: new Map() } as any;
    const renderer = new LiveEntityRenderer(
        app,
        {} as any,
        {} as any,
        workerPool,
        seqs,
        mapManager,
        world,
    );
    renderer.objTypeLoader = objs;
    renderer.locTypeLoader = locs;
    return { renderer, asked };
}

const camera = new Camera(3200, -6, 3195, -185, 0);

test("the renderer draws an obj stack without the objs that the cache does not hold", () => {
    const state = new WorldState(locs, seqs, {} as any, spots);
    const feed = state.newFeedId();
    state.apply(feed, 1, createWorld(), [
        AREA,
        { e: "oa", x: 3201, z: 3200, l: 0, id: 9012, n: 1 },
        { e: "oa", x: 3202, z: 3200, l: 0, id: 9012, n: 1 },
        { e: "oa", x: 3202, z: 3200, l: 0, id: BONES, n: 1 },
    ]);
    const { renderer, asked } = createRenderer(createWorld());
    renderer.worldState = state;
    renderer.prepare(3, camera, 64);
    expect(asked).toEqual(["o" + BONES]);
    expect(logged(warn, "obj 9012,")).toBe(1);
    expect(error).not.toHaveBeenCalled();
});

test("the console names a worn obj that the cache does not hold", () => {
    const world = createWorld();
    tick(world, { p: [{ i: 1, f: 1, x: 3200, z: 3200, l: 0, ap: appearance(READY, 9013) }] });
    const { renderer, asked } = createRenderer(world);
    renderer.prepare(3, camera, 64);
    renderer.prepare(3, camera, 64);
    expect(asked.length).toBe(1);
    expect(logged(warn, "obj 9013,")).toBe(1);
});

test("an entity that can not be drawn leaves the others drawn", () => {
    const world = createWorld();
    tick(world, {
        n: [
            { i: 7, f: 1, t: NPC, x: 3200, z: 3196, l: 0 },
            { i: 8, f: 1, t: NPC, x: 3201, z: 3200, l: 0 },
        ],
    });
    Object.defineProperty(world.npcs.get(7), "secondaryAnimFrame", {
        get() {
            throw new Error("broken body");
        },
    });
    const { renderer, asked } = createRenderer(world);
    renderer.prepare(3, camera, 64);
    renderer.prepare(3, camera, 64);
    expect(asked).toEqual(["n" + NPC + "@" + READY]);
    expect(logged(error, "broken body")).toBe(1);
});
