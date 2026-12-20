jest.mock("./npc-spawns-2004.json?url", () => "/static/media/npc-spawns-2004.json", {
    virtual: true,
});
jest.mock("./npc-spawns-2009.json?url", () => "/static/media/npc-spawns-2009.json", {
    virtual: true,
});
jest.mock("./npc-spawns-osrs.json?url", () => "/static/media/npc-spawns-osrs.json", {
    virtual: true,
});

describe("NpcSpawn memoization and single-rev guard", () => {
    const origFetch = (globalThis as any).fetch;
    const origRev = process.env.REACT_APP_CACHE_REV;

    afterEach(() => {
        (globalThis as any).fetch = origFetch;
        if (origRev === undefined) {
            delete process.env.REACT_APP_CACHE_REV;
        } else {
            process.env.REACT_APP_CACHE_REV = origRev;
        }
    });

    test("memoizes concurrent and repeat fetchNpcSpawns calls and evicts failures", async () => {
        const spawns = [{ id: 1, x: 3200, y: 3200, level: 0 }];
        const fetchMock = jest
            .fn()
            .mockResolvedValueOnce({ ok: false, status: 503 })
            .mockResolvedValue({ ok: true, json: async () => spawns });
        (globalThis as any).fetch = fetchMock;

        const { fetchNpcSpawns, clearNpcSpawnsCache } = require("./NpcSpawn");
        clearNpcSpawnsCache();

        await expect(fetchNpcSpawns("/npc-spawns-2004.json")).rejects.toThrow(/503/);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        const [a, b] = await Promise.all([
            fetchNpcSpawns("/npc-spawns-2004.json"),
            fetchNpcSpawns("/npc-spawns-2004.json"),
        ]);
        const c = await fetchNpcSpawns("/npc-spawns-2004.json");
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(a).toBe(spawns);
        expect(b).toBe(spawns);
        expect(c).toBe(spawns);
    });

    test("excludes oldschool and >474 spawn bundles when REACT_APP_CACHE_REV=289", () => {
        process.env.REACT_APP_CACHE_REV = "289";
        let NpcSpawn!: typeof import("./NpcSpawn");
        jest.isolateModules(() => {
            NpcSpawn = require("./NpcSpawn");
        });
        expect(
            NpcSpawn.getNpcSpawnsUrl({
                name: "rs-sdk-289",
                game: "runescape",
                environment: "live",
                revision: 289,
                timestamp: "",
                size: 1,
            }),
        ).toBe("/static/media/npc-spawns-2004.json");
        expect(() =>
            NpcSpawn.getNpcSpawnsUrl({
                name: "osrs",
                game: "oldschool",
                environment: "live",
                revision: 220,
                timestamp: "",
                size: 1,
            }),
        ).toThrow(/excluded/i);
        expect(() =>
            NpcSpawn.getNpcSpawnsUrl({
                name: "rs2-2009",
                game: "runescape",
                environment: "live",
                revision: 550,
                timestamp: "",
                size: 1,
            }),
        ).toThrow(/excluded/i);
    });
});

describe("rev-289 worldmap locations and NPC spawns", () => {
    const fs = require("fs");
    const path = require("path");
    let cachedLocations: {
        locations: Array<{ name: string; coords: number[]; size?: string }>;
    } | null = null;
    let cachedSpawns: Array<{
        id: number;
        name: string;
        x: number;
        y: number;
        level: number;
    }> | null = null;

    const getLocations = () => {
        if (!cachedLocations) {
            const locationsPath = path.resolve(
                __dirname,
                "../../../components/rs/worldmap/locations.json",
            );
            cachedLocations = JSON.parse(fs.readFileSync(locationsPath, "utf8"));
        }
        return cachedLocations!;
    };

    const getSpawns = () => {
        if (!cachedSpawns) {
            const spawnsPath = path.resolve(__dirname, "./npc-spawns-2004.json");
            cachedSpawns = JSON.parse(fs.readFileSync(spawnsPath, "utf8"));
        }
        return cachedSpawns!;
    };

    test("locations.json includes rev-289 agility, skullball, and experiment cave entries", () => {
        const data = getLocations();
        const byName = new Map(data.locations.map((loc) => [loc.name, loc.coords]));

        expect(byName.get("Werewolf Agility Course")).toEqual([3538, 9873, 0]);
        expect(byName.get("Werewolf Agility Entrance")).toEqual([3543, 3463, 0]);
        expect(byName.get("Werewolf Skullball")).toEqual([3549, 9867, 0]);
        expect(byName.get("Experiment Cave")).toEqual([3525, 9932, 0]);
    });

    test("npc-spawns-2004.json includes valid rev-289 Slayer, Fenkenstrain, and Werewolf spawns", () => {
        const spawns = getSpawns();
        const seenRev289 = new Set<string>();
        const invalid: string[] = [];
        const names = new Set<string>();

        for (let i = 0; i < spawns.length; i++) {
            const s = spawns[i];
            if (
                !Number.isFinite(s.id) ||
                typeof s.name !== "string" ||
                s.name.trim().length === 0 ||
                !Number.isFinite(s.x) ||
                !Number.isFinite(s.y) ||
                !Number.isFinite(s.level)
            ) {
                invalid.push(`invalid spawn at ${i}: ${JSON.stringify(s)}`);
            } else {
                names.add(s.name);
            }
            if (s.id >= 1590) {
                const key = `${s.id},${s.x},${s.y},${s.level}`;
                if (seenRev289.has(key)) {
                    invalid.push(`duplicate rev-289 spawn at ${i}: ${key}`);
                }
                seenRev289.add(key);
            }
        }
        expect(invalid).toEqual([]);

        for (const expected of [
            "Abyssal demon",
            "Duradel",
            "Dr Fenkenstrain",
            "Skullball Boss",
            "Experiment",
            "Turael",
            "Mazchna",
            "Vannaka",
            "Chaeldar",
            "Agility Boss",
            "Agility Trainer",
            "Skullball Trainer",
            "Fenkenstrain's Monster",
            "Gardener Ghost",
            "Bronze dragon",
            "Iron dragon",
            "Steel dragon",
        ]) {
            expect(names.has(expected)).toBe(true);
        }
    });
});
