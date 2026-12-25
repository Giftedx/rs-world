import { TextDecoder, TextEncoder } from "util";

import { Hasher } from "./Hasher";

Object.assign(globalThis, { TextDecoder, TextEncoder });

test("callers at the same time share one start of the WebAssembly", async () => {
    const [a, b] = await Promise.all([Hasher.init(), Hasher.init()]);
    expect(a).toBe(b);
    const data = new Uint8Array([1, 2, 3]);
    expect(Hasher.hash32(data)).toBe(a.h32Raw(data));
    expect(Hasher.hash32(data)).toBe(Hasher.hash32js(data));
});
