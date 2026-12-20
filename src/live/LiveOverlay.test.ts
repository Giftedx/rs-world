// Unit tests for the name overlay: a frame that would draw what the canvas already shows leaves the canvas as it is.
import { Camera } from "../mapviewer/Camera";
import { LiveNpc, LivePlayer } from "./LiveEntity";
import { LiveOverlay, combatLevelColour } from "./LiveOverlay";
import { markers } from "./Markers";

const METHODS = new Set([
    "setTransform",
    "clearRect",
    "fillText",
    "fillRect",
    "drawImage",
    "beginPath",
    "moveTo",
    "lineTo",
    "closePath",
    "fill",
    "stroke",
    "arc",
    "save",
    "restore",
]);

// A 2D context that records the names of the draw calls (jsdom has no canvas).
function fakeContext(calls: string[]): CanvasRenderingContext2D {
    const state: Record<string | symbol, unknown> = {};
    return new Proxy(state, {
        get: (target, prop) => {
            if (prop === "measureText") return (text: string) => ({ width: text.length * 6 });
            if (typeof prop === "string" && METHODS.has(prop)) return () => calls.push(prop);
            return target[prop];
        },
        set: (target, prop, value) => {
            target[prop] = value;
            return true;
        },
    }) as unknown as CanvasRenderingContext2D;
}

function player(id: number, name: string, tileX: number, tileZ: number): LivePlayer {
    const p = new LivePlayer(id);
    p.name = name;
    p.x = tileX * 128 + 64;
    p.z = tileZ * 128 + 64;
    return p;
}

function controller(players: LivePlayer[]) {
    return {
        options: {
            showPlayers: true,
            showNpcs: true,
            showPlayerNames: true,
            showNpcNames: false,
            showChat: true,
            showCombat: true,
        },
        world: { players: new Map(players.map((p) => [p.id, p])), npcs: new Map(), loopCycle: 0 },
        getFollowed: () => undefined,
        worldState: undefined,
        headIconSprites: [],
        hitmarkSprites: [],
    } as any;
}

// The follow orbit around tile (3200, 3200): 11 tiles out, south of the player, looking north and down.
function followCamera(): Camera {
    const camera = new Camera(3200.5, -6.7, 3191.2, -185, 0);
    camera.update(800, 600);
    return camera;
}

let calls: string[];
let overlay: LiveOverlay;
const ground = () => 0;

beforeEach(() => {
    calls = [];
    jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
        () => fakeContext(calls) as any,
    );
    overlay = new LiveOverlay();
    Object.defineProperty(overlay.canvas, "clientWidth", { configurable: true, value: 800 });
    Object.defineProperty(overlay.canvas, "clientHeight", { configurable: true, value: 600 });
});

afterEach(() => {
    jest.restoreAllMocks();
});

test("a still view draws its names once and then leaves the canvas alone", () => {
    const live = controller([player(1, "Alice", 3200, 3200)]);
    const camera = followCamera();
    overlay.draw(live, camera, ground, 3, 64, 8, []);
    expect((overlay as any).overlays.map((o: { name?: string }) => o.name)).toEqual(["Alice"]);
    expect(calls).toContain("clearRect");
    expect(calls).toContain("fillText");
    const drawn = calls.length;

    overlay.draw(live, camera, ground, 3, 64, 8, []);
    overlay.draw(live, camera, ground, 3, 64, 8, []);
    expect(calls.length).toBe(drawn);
    expect(overlay.painted).toBe(1);
    expect(overlay.skipped).toBe(2);
});

test("a moved player, a chat line, a moved camera, a new overlay message and a new size each redraw", () => {
    const alice = player(1, "Alice", 3200, 3200);
    const live = controller([alice]);
    const camera = followCamera();
    overlay.draw(live, camera, ground, 3, 64, 8, []);
    expect(overlay.painted).toBe(1);

    alice.x += 32;
    overlay.draw(live, camera, ground, 3, 64, 8, []);
    expect(overlay.painted).toBe(2);

    alice.chatMessage = "hello";
    alice.chatTimer = 50;
    overlay.draw(live, camera, ground, 3, 64, 8, []);
    expect(overlay.painted).toBe(3);

    camera.pos[0] += 0.25;
    camera.update(800, 600);
    overlay.draw(live, camera, ground, 3, 64, 8, []);
    expect(overlay.painted).toBe(4);

    markers.setOverlay({});
    overlay.draw(live, camera, ground, 3, 64, 8, []);
    expect(overlay.painted).toBe(5);

    Object.defineProperty(overlay.canvas, "clientWidth", { configurable: true, value: 640 });
    overlay.draw(live, camera, ground, 3, 64, 8, []);
    expect(overlay.painted).toBe(6);

    overlay.draw(live, camera, ground, 3, 64, 8, []);
    expect(overlay.painted).toBe(6);
    expect(overlay.skipped).toBe(1);
});

test("a far player's name that moves redraws", () => {
    const live = controller([]);
    const camera = followCamera();
    const far = [{ name: "Bob", x: 3202 * 128, z: 3205 * 128, groundY: 0, height: 200 }];
    overlay.draw(live, camera, ground, 3, 64, 8, far);
    expect(calls).toContain("fillText");
    overlay.draw(live, camera, ground, 3, 64, 8, far);
    expect(overlay.painted).toBe(1);
    far[0].x += 64;
    overlay.draw(live, camera, ground, 3, 64, 8, far);
    expect(overlay.painted).toBe(2);
});

test("knownWidth/knownHeight avoid reading canvas layout properties", () => {
    const live = controller([player(1, "Alice", 3200, 3200)]);
    const camera = followCamera();
    const widthGetter = jest.fn(() => 800);
    const heightGetter = jest.fn(() => 600);
    Object.defineProperty(overlay.canvas, "clientWidth", { configurable: true, get: widthGetter });
    Object.defineProperty(overlay.canvas, "clientHeight", { configurable: true, get: heightGetter });

    overlay.draw(live, camera, ground, 3, 64, 8, [], undefined, 800, 600);
    expect(overlay.painted).toBe(1);
    expect(widthGetter).not.toHaveBeenCalled();
    expect(heightGetter).not.toHaveBeenCalled();
});

test("compact mode suppresses floor item labels while full view declutters and caps them per tile", () => {
    markers.setOverlay({ ground: { prices: { bones: 10, "rune scimitar": 15000, coins: 1 }, min: 0 } });
    try {
        const worldState = {
            objVersion: 1,
            objTiles: new Map([
                [
                    1,
                    {
                        x: 3200,
                        z: 3200,
                        level: 0,
                        objs: [
                            { id: 1, count: 1 },
                            { id: 2, count: 1 },
                            { id: 3, count: 500 },
                            { id: 4, count: 1 },
                            { id: 5, count: 1 },
                        ],
                    },
                ],
            ]),
        };
        const names: Record<number, string> = {
            1: "Bones",
            2: "Rune scimitar",
            3: "Coins",
            4: "Raw chicken",
            5: "Feather",
        };
        const live = { ...controller([]), worldState };
        const extra = {
            groundAt: () => 0,
            objName: (id: number) => names[id],
            groundVersion: () => 1,
        };
        const camera = followCamera();

        // Compact wall pane: zero ground-item fillText calls.
        calls.length = 0;
        overlay.draw(live, camera, ground, 3, 64, 8, [], extra, 360, 220, true);
        expect(calls.filter((c) => c === "fillText").length).toBe(0);

        // Full single view: draws up to 4 item labels (2 fillText per label = shadow + fill => <= 8 calls).
        calls.length = 0;
        overlay.draw(live, camera, ground, 3, 64, 8, [], extra, 800, 600, false);
        const textCalls = calls.filter((c) => c === "fillText").length;
        expect(textCalls).toBeGreaterThan(0);
        expect(textCalls).toBeLessThanOrEqual(8);
    } finally {
        markers.setOverlay({});
    }
});

test("combatLevelColour matches RuneLite NPC level delta gradient and preserves marked NPC colours", () => {
    expect(combatLevelColour(100, 80)).toBe("#ff3030");
    expect(combatLevelColour(88, 80)).toBe("#ff5000");
    expect(combatLevelColour(85, 80)).toBe("#ff8000");
    expect(combatLevelColour(80, 80)).toBe("#ffff00");
    expect(combatLevelColour(75, 80)).toBe("#b0ff00");
    expect(combatLevelColour(72, 80)).toBe("#60ff00");
    expect(combatLevelColour(60, 80)).toBe("#00ff00");

    const followed = player(1, "Hero", 3200, 3200);
    followed.combatLevel = 50;
    const npc = new LiveNpc(2);
    npc.x = 3200 * 128 + 64;
    npc.z = 3200 * 128 + 64;
    (npc as any).visibleType = { id: 1615, name: "Abyssal demon", combatLevel: 124 };
    const live = {
        ...controller([followed]),
        options: { ...controller([]).options, showNpcNames: true },
        world: { players: new Map([[1, followed]]), npcs: new Map([[2, npc]]), loopCycle: 0 },
        getFollowed: () => followed,
    } as any;
    const camera = followCamera();
    overlay.draw(live, camera, ground, 3, 64, 8, []);
    const unmarked = (overlay as any).overlays.find((o: any) => o.e === npc);
    expect(unmarked?.nameColour).toBe("#ff3030");

    markers.setOverlay({ npcs: [{ types: [1615], colour: "#00ffff" }] });
    try {
        overlay.draw(live, camera, ground, 3, 64, 8, []);
        const marked = (overlay as any).overlays.find((o: any) => o.e === npc);
        expect(marked?.nameColour).toBe("#00ffff");
    } finally {
        markers.setOverlay({});
    }
});

test("reuses groundRows buffer sorted highest-value first with value-tier colours and clears on dispose", () => {
    const drawn: string[] = [];
    const origCtx = (overlay as any).ctx;
    (overlay as any).ctx = new Proxy(origCtx, {
        get: (target, prop) => {
            if (prop === "fillText") return (text: string) => drawn.push(text);
            return target[prop];
        },
        set: (target, prop, value) => {
            target[prop] = value;
            return true;
        },
    });
    markers.setOverlay({
        ground: {
            prices: { "abyssal whip": 2_500_000, "rune scimitar": 20_000, bones: 100 },
            min: 0,
        },
    });
    try {
        const worldState = {
            objVersion: 1,
            objTiles: new Map([
                [
                    1,
                    {
                        x: 3200,
                        z: 3200,
                        level: 0,
                        objs: [
                            { id: 1, count: 1 },
                            { id: 2, count: 1 },
                            { id: 3, count: 1 },
                        ],
                    },
                ],
            ]),
        };
        const names: Record<number, string> = {
            1: "Bones",
            2: "Abyssal whip",
            3: "Rune scimitar",
        };
        const live = { ...controller([]), worldState };
        const extra = {
            groundAt: () => 0,
            objName: (id: number) => names[id],
            groundVersion: () => 1,
        };
        overlay.draw(live, followCamera(), ground, 3, 64, 8, [], extra, 800, 600, false);
        const rowsRef = (overlay as any).groundRows;
        expect(rowsRef.map((r: any) => r.colour)).toEqual(["#ff9600", "#66b2ff", "#ffffff"]);
        expect(rowsRef.map((r: any) => r.sortValue)).toEqual([2_500_000, 20_000, 100]);
        expect(drawn.some((t) => t.startsWith("Abyssal whip"))).toBe(true);
        overlay.dispose();
        expect(rowsRef.length).toBe(0);
    } finally {
        (overlay as any).ctx = origCtx;
        markers.setOverlay({});
    }
});

test("hitmarks reuse collected groundY, ground row objects are pooled, and negative health clamps fill width", () => {
    const rects: number[][] = [];
    const origCtx = (overlay as any).ctx;
    (overlay as any).ctx = new Proxy(origCtx, {
        get: (target, prop) => {
            if (prop === "fillRect") return (...args: number[]) => rects.push(args);
            return target[prop];
        },
        set: (target, prop, value) => {
            target[prop] = value;
            return true;
        },
    });
    try {
        const p = player(1, "Alice", 3200, 3200);
        p.health = -5;
        p.totalHealth = 10;
        p.combatCycle = 500;
        p.damageCycles[0] = 50;
        p.damageValues[0] = 1;
        const groundCalls = jest.fn(() => 0);
        const live = controller([p]);
        overlay.draw(live, followCamera(), groundCalls, 3, 64, 8, [], undefined, 800, 600, false);
        expect(groundCalls).toHaveBeenCalledTimes(1);
        // Negative health should draw only the 30px red remainder, never a negative green width.
        expect(rects.every((r) => r[2] >= 0)).toBe(true);
        expect(rects).toHaveLength(1);
        expect(rects[0][2]).toBe(30);

        // Ground-item row objects are reused across redraws instead of reallocated.
        markers.setOverlay({ ground: { prices: { bones: 10 }, min: 0 } });
        const ws = {
            objVersion: 1,
            objTiles: new Map([
                [1, { x: 3200, z: 3200, level: 0, objs: [{ id: 1, count: 1 }] }],
            ]),
        };
        const extra = {
            groundAt: () => 0,
            objName: () => "Bones",
            groundVersion: () => 1,
        };
        overlay.draw({ ...controller([]), worldState: ws }, followCamera(), ground, 3, 64, 8, [], extra, 800, 600, false);
        const firstRow = (overlay as any).groundRows[0];
        ws.objVersion = 2;
        overlay.draw({ ...controller([]), worldState: ws }, followCamera(), ground, 3, 64, 8, [], extra, 800, 600, false);
        expect((overlay as any).groundRows[0]).toBe(firstRow);
        overlay.dispose();
        expect((overlay as any).groundRowPool.length).toBe(0);
    } finally {
        (overlay as any).ctx = origCtx;
        markers.setOverlay({});
    }
});
