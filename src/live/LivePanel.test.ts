import {
    buildWorldMapImagesKey,
    buildWorldMapMarkersKey,
    formatWorldMapCoords,
} from "../components/rs/worldmap/WorldMap";
import { formatFollowedMeta, formatLiveStats, formatPlayerFilterCount } from "./LivePanel";

describe("formatLiveStats", () => {
    it("returns empty optional strings when no NPCs or ticks received", () => {
        expect(formatLiveStats(5, 0, 600, 0)).toEqual({ npcsText: "", tickText: "" });
    });

    it("formats NPC count and rounded tick ms when present", () => {
        expect(formatLiveStats(12, 340, 399.6, 10)).toEqual({
            npcsText: "340 NPCs",
            tickText: "400ms",
        });
    });

    it("guards against non-positive or non-finite tickMs", () => {
        expect(formatLiveStats(1, 5, 0, 3)).toEqual({ npcsText: "5 NPCs", tickText: "" });
        expect(formatLiveStats(1, -2, Number.NaN, 3)).toEqual({ npcsText: "", tickText: "" });
    });
});

describe("formatWorldMapCoords", () => {
    it("floors fractional coordinates and omits surface level", () => {
        expect(formatWorldMapCoords(3222.9, 3218.4)).toBe("(3222, 3218)");
        expect(formatWorldMapCoords(3222.1, 3218.9, 0)).toBe("(3222, 3218)");
    });

    it("appends plane indicator for upper levels", () => {
        expect(formatWorldMapCoords(3428.7, 3554.2, 1)).toBe("(3428, 3554) · L1");
        expect(formatWorldMapCoords(3428, 3554, 2)).toBe("(3428, 3554) · L2");
    });
});

describe("formatPlayerFilterCount", () => {
    it("returns empty string for empty or whitespace queries", () => {
        expect(formatPlayerFilterCount(10, 10, "")).toBe("");
        expect(formatPlayerFilterCount(10, 10, "   ")).toBe("");
    });

    it("formats matching count for active queries including zero matches", () => {
        expect(formatPlayerFilterCount(3, 25, "haggis")).toBe("3 / 25 matching");
        expect(formatPlayerFilterCount(0, 25, "nobody")).toBe("0 / 25 matching");
    });
});

describe("formatFollowedMeta", () => {
    it("returns empty strings when player is undefined", () => {
        expect(formatFollowedMeta(undefined)).toEqual({ combatText: "", coordsTitle: "" });
    });

    it("formats surface and upper-level coordinates and omits zero combat", () => {
        expect(
            formatFollowedMeta({ x: 3222 * 128 + 64, z: 3218 * 128 + 64, level: 0, combatLevel: 126 }),
        ).toEqual({
            combatText: "cb 126",
            coordsTitle: "(3222, 3218)",
        });
        expect(
            formatFollowedMeta({ x: 3428 * 128 + 64, z: 3554 * 128 + 64, level: 2, combatLevel: 0 }),
        ).toEqual({
            combatText: "",
            coordsTitle: "(3428, 3554) · L2",
        });
    });
});

describe("WorldMap key helpers", () => {
    it("produces stable keys for identical frames and changes when tiles or markers move", () => {
        const a = buildWorldMapImagesKey([
            { id: 1, url: "blob:1", left: 0, bottom: 0, size: 192 },
        ]);
        const b = buildWorldMapImagesKey([
            { id: 1, url: "blob:1", left: 0, bottom: 0, size: 192 },
        ]);
        const c = buildWorldMapImagesKey([
            { id: 1, url: "blob:1", left: 3, bottom: 0, size: 192 },
        ]);
        expect(a).toBe(b);
        expect(a).not.toBe(c);
        expect(buildWorldMapImagesKey([])).toBe("");

        const m1 = buildWorldMapMarkersKey([
            { key: "p1", left: 10, bottom: 20, dotSize: 8, color: "#0f0", label: "Alice" },
        ]);
        const m2 = buildWorldMapMarkersKey([
            { key: "p1", left: 10, bottom: 20, dotSize: 8, color: "#0f0", label: "Alice" },
        ]);
        const m3 = buildWorldMapMarkersKey([
            { key: "p1", left: 12, bottom: 20, dotSize: 8, color: "#0f0", label: "Alice" },
        ]);
        expect(m1).toBe(m2);
        expect(m1).not.toBe(m3);
        expect(buildWorldMapMarkersKey([])).toBe("");
    });
});
