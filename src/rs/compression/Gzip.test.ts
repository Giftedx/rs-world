import { gzipSync } from "zlib";

import { Gzip } from "./Gzip";

const bytes = Uint8Array.from({ length: 200000 }, (_, i) => (i * i) >> 5);
const packed = Uint8Array.from(gzipSync(bytes));

test("unpacks to a buffer that holds the data and nothing else", () => {
    const unpacked = Gzip.decompress(packed);
    expect(unpacked.buffer.byteLength).toBe(bytes.length);
    expect(Buffer.compare(Buffer.from(unpacked), Buffer.from(bytes))).toBe(0);
});

test("throws for data that is not gzip, is cut short or is empty", () => {
    expect(() => Gzip.decompress(Uint8Array.of(1, 2, 3))).toThrow("incorrect header check");
    expect(() => Gzip.decompress(packed.subarray(0, packed.length >> 1))).toThrow("buffer error");
    expect(() => Gzip.decompress(new Uint8Array(0))).toThrow("buffer error");
});
