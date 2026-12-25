import { LiveWorld } from "./LiveWorld";

// 1 shows npc 2 to a player who hasn't started the quest, 3 shows them nothing.
const TYPES: Record<number, any> = {
    1: { id: 1, name: "Base", combatLevel: 1, transforms: [2, -1], transform: () => TYPES[2] },
    2: { id: 2, name: "Dr Fenkenstrain", combatLevel: -1 },
    3: {
        id: 3,
        name: "Lord Rologarth",
        combatLevel: 1,
        transforms: [-1],
        transform: () => undefined,
    },
    4: { id: 4, name: "Banshee", combatLevel: 23 },
};

// The cache holds each npc type above, and the one seq that a decoded appearance names.
function createWorld(): LiveWorld {
    const npcs = { load: (id: number) => TYPES[id], getCount: () => 5 } as any;
    const seqs = { load: () => ({}), getCount: () => 1 } as any;
    return new LiveWorld(npcs, seqs, {} as any, undefined, {} as any);
}

function npcFor(type: number) {
    const world = createWorld();
    world.applyTick({
        t: "tick",
        k: 1,
        ms: 400,
        n: [{ i: 7, f: 1, t: type, x: 3200, z: 3200, l: 0 }],
    });
    return world.npcs.get(7)!;
}

test("an npc that depends on a variable is shown as the npc it swaps in", () => {
    const npc = npcFor(1);
    expect(npc.npcType.id).toBe(1);
    expect(npc.visibleType?.id).toBe(2);
    expect(npc.getName()).toBe("Dr Fenkenstrain");
    expect(npc.getCombatLevel()).toBe(-1);
});

test("a hidden npc has nothing to show", () => {
    expect(npcFor(3).visibleType).toBeUndefined();
});

test("any other npc is shown as itself", () => {
    expect(npcFor(4).visibleType?.id).toBe(4);
});

test("applyRoster reuses slot index across deltas and survives area-stream resets", () => {
    const world = createWorld();
    world.applyRoster({
        t: "roster",
        k: 10,
        npcs: 5,
        p: [
            [1, "Alice", 3200, 3200, 0, 50],
            [2, "Bob", 3210, 3210, 0, 75],
        ],
    });
    expect(world.rosterPlayers).toEqual([
        [1, "Alice", 3200, 3200, 0, 50],
        [2, "Bob", 3210, 3210, 0, 75],
    ]);

    world.applyTick({ t: "tick", k: 11, ms: 400, reset: 1 });
    world.applyRoster({
        t: "roster",
        d: 1,
        k: 12,
        npcs: 6,
        lv: [1],
        j: [[3, "Carol", 3220, 3220, 1, 90]],
        m: [[2, 3212, 3215, 0, 76]],
    });
    expect(world.rosterPlayers).toEqual([
        [2, "Bob", 3212, 3215, 0, 76],
        [3, "Carol", 3220, 3220, 1, 90],
    ]);

    // Second delta moves Carol without combat override and drops Bob.
    world.applyRoster({
        t: "roster",
        d: 1,
        k: 13,
        npcs: 6,
        lv: [2],
        j: [],
        m: [[3, 3225, 3225, 1, undefined as any]],
    });
    expect(world.rosterPlayers).toEqual([[3, "Carol", 3225, 3225, 1, 90]]);
});

test("applyRoster delta mutates moving player tuple in place while returning a new array reference", () => {
    const world = createWorld();
    const alice = [1, "Alice", 3200, 3200, 0, 50] as [
        number,
        string,
        number,
        number,
        number,
        number,
    ];
    world.applyRoster({ t: "roster", k: 1, npcs: 0, p: [alice] });
    const prevRoster = world.rosterPlayers;

    world.applyRoster({
        t: "roster",
        d: 1,
        k: 2,
        npcs: 0,
        lv: [],
        j: [],
        m: [[1, 3205, 3210, 1, 55]],
    });
    expect(world.rosterPlayers).not.toBe(prevRoster);
    expect(world.rosterPlayers[0]).toBe(alice);
    expect(world.rosterPlayers[0]).toEqual([1, "Alice", 3205, 3210, 1, 55]);
});

test("findPlayer maintains case-insensitive index across replacements, removals, and clear", () => {
    const world = createWorld();
    const makeAp = (name: string) => {
        const chars = "_abcdefghijklmnopqrstuvwxyz0123456789";
        let hash = 0n;
        for (const ch of name.toLowerCase()) {
            const idx = chars.indexOf(ch);
            hash = hash * 37n + BigInt(idx < 0 ? 0 : idx);
        }
        const nameBytes = Array.from({ length: 8 }, (_, i) =>
            Number((hash >> BigInt((7 - i) * 8)) & 0xffn),
        );
        const bytes = [
            0,
            0,
            ...Array(12).fill(0),
            ...Array(5).fill(0),
            ...Array(14).fill(0),
            ...nameBytes,
            50,
            0,
            0,
        ];
        return btoa(String.fromCharCode(...bytes));
    };
    const p1 = { i: 4, f: 1, x: 3200, z: 3200, l: 0, ap: makeAp("Alice") };
    world.applyTick({ t: "tick", k: 1, ms: 400, p: [p1 as any] });
    const first = world.players.get(4)!;
    expect(world.findPlayer("alice")).toBe(first);

    // Replace slot 4 with a new player name.
    world.applyTick({
        t: "tick",
        k: 2,
        ms: 400,
        p: [{ i: 4, f: 1, x: 3200, z: 3200, l: 0, ap: makeAp("Bob") } as any],
    });
    expect(world.findPlayer("alice")).toBeUndefined();
    expect(world.findPlayer("BOB")).toBe(world.players.get(4)!);

    // Remove via rp.
    world.applyTick({ t: "tick", k: 3, ms: 400, rp: [4] });
    expect(world.findPlayer("bob")).toBeUndefined();

    // Clear removes indexed entries.
    world.applyTick({
        t: "tick",
        k: 4,
        ms: 400,
        p: [{ i: 5, f: 1, x: 3200, z: 3200, l: 0, ap: makeAp("Carol") } as any],
    });
    expect(world.findPlayer("carol")).toBe(world.players.get(5)!);
    world.clear();
    expect(world.findPlayer("carol")).toBeUndefined();
});

test("findRosterPlayer tracks full rosters, delta joins/moves/leaves, and slot name reuse in O(1)", () => {
    const world = createWorld();
    const alice = [1, "Alice", 3200, 3200, 0, 50] as [
        number,
        string,
        number,
        number,
        number,
        number,
    ];
    const bob = [2, "Bob", 3210, 3210, 0, 75] as [number, string, number, number, number, number];
    world.applyRoster({ t: "roster", k: 1, npcs: 0, p: [alice, bob] });
    expect(world.findRosterPlayer("ALICE")).toBe(alice);
    expect(world.findRosterPlayer("bob")).toBe(bob);

    // Move delta updates the same tuple in place, leave drops Alice, join replaces slot 2 with Carol.
    world.applyRoster({
        t: "roster",
        d: 1,
        k: 2,
        npcs: 0,
        lv: [1],
        j: [[2, "Carol", 3220, 3225, 1, 90]],
        m: [[2, 3221, 3226, 2, 91]],
    });
    expect(world.findRosterPlayer("alice")).toBeUndefined();
    expect(world.findRosterPlayer("bob")).toBeUndefined();
    expect(world.findRosterPlayer("carol")).toEqual([2, "Carol", 3221, 3226, 2, 91]);
});
