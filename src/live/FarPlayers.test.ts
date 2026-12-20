import { FarPlayers, farSquareKey } from "./FarPlayers";

test("FarPlayers recycles emptied square lists and resets glide pacing on clear", () => {
    const far = new FarPlayers();
    const key1 = farSquareKey(3200 * 128 + 64, 3200 * 128 + 64);
    const key2 = farSquareKey(3400 * 128 + 64, 3400 * 128 + 64);

    far.update([[1, "Alice", 3200, 3200, 0, 10]], 1, 0);
    const originalList = far.squares.get(key1)!;
    expect(originalList).toHaveLength(1);

    // Move Alice to a different 64-tile square -> old square list returns to pool and is reused.
    far.update([[1, "Alice", 3400, 3400, 0, 10]], 2, 100);
    expect(far.squares.has(key1)).toBe(false);
    expect(far.squares.get(key2)).toHaveLength(1);

    // Moving back to key1 reuses the pooled array rather than allocating a new one.
    far.update([[1, "Alice", 3200, 3200, 0, 10]], 3, 200);
    expect(far.squares.get(key1)).toBe(originalList);

    // clear() resets glide timing and clears pooled lists.
    far.clear();
    expect(far.players.size).toBe(0);
    expect(far.squares.size).toBe(0);
    expect((far as any).listPool).toHaveLength(0);
    expect((far as any).intervalCycles).toBe(150);
    expect((far as any).glideStartCycle).toBe(0);
});
