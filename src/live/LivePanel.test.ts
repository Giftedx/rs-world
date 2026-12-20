import { formatWorldMapCoords } from "../components/rs/worldmap/WorldMap";
import { formatLiveStats } from "./LivePanel";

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
