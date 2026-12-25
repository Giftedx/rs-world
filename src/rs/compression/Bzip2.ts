// The cache leaves out the header "BZh1" of the bzip2 format. The 1 means blocks of 100 kB at most.
const BLOCK_SIZE = 100000;
const GROUP_SIZE = 50;
const MAX_TABLES = 6;
const MAX_SYMBOLS = 258;
const MAX_CODE_BITS = 20;
const ROW = MAX_CODE_BITS + 2;
// A code of up to this many bits takes one look into the table `fast`.
const FAST_BITS = 10;
const FAST_SIZE = 1 << FAST_BITS;

const CRC_TABLE = Int32Array.from({ length: 256 }, (_, i) => {
    let crc = i << 24;
    for (let bit = 0; bit < 8; bit++) {
        crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
    }
    return crc;
});

// Work memory for one block, kept for the next one: a start of the viewer unpacks more than a hundred blocks.
const block = new Uint32Array(BLOCK_SIZE);
const selectors = new Uint8Array(1 << 15);
const fast = new Uint16Array(MAX_TABLES * FAST_SIZE); // symbol << 4 | bits of its code, or 0
const limit = new Int32Array(MAX_TABLES * ROW); // for each code length: the first code that is too high
const offset = new Int32Array(MAX_TABLES * ROW); // for each code length: from a code to its place in `symbols`
const symbols = new Uint16Array(MAX_TABLES * MAX_SYMBOLS);

function check(ok: unknown, what: string): asserts ok {
    if (!ok) {
        throw new Error("Invalid bzip2 data: " + what);
    }
}

function setTable(table: number, lengths: number[]): void {
    const row = table * ROW;
    let code = 0;
    let count = 0;
    for (let bits = 1; bits <= MAX_CODE_BITS; bits++) {
        offset[row + bits] = count - code;
        for (let symbol = 0; symbol < lengths.length; symbol++) {
            if (lengths[symbol] !== bits) {
                continue;
            }
            if (bits <= FAST_BITS) {
                const from = table * FAST_SIZE + (code << (FAST_BITS - bits));
                fast.fill((symbol << 4) | bits, from, from + (1 << (FAST_BITS - bits)));
            }
            symbols[table * MAX_SYMBOLS + count++] = symbol;
            code++;
        }
        limit[row + bits] = code;
        code <<= 1;
    }
}

// Plain code and not libbz2 as WebAssembly: the loader of such a build (@foxglove/wasm-bz2) makes functions from text,
// and a content policy without 'unsafe-eval' blocks that.
export class Bzip2 {
    static decompress(compressed: Uint8Array, actualSize: number): Int8Array {
        const out = new Int8Array(actualSize);
        let outPos = 0;
        let pos = 0;
        let buffer = 0;
        let held = 0;

        // Up to 24 bits. Past the end of the data come zeros, and each loop below ends on zeros.
        const read = (bits: number): number => {
            while (held < bits) {
                buffer = (buffer << 8) | compressed[pos++];
                held += 8;
            }
            held -= bits;
            return (buffer >>> held) & ((1 << bits) - 1);
        };

        for (;;) {
            const magic0 = read(24);
            const magic1 = read(24);
            const blockCrc = (read(16) << 16) | read(16);
            if (magic0 === 0x177245 && magic1 === 0x385090) {
                break;
            }
            check(magic0 === 0x314159 && magic1 === 0x265359, "no block");
            check(!read(1), "randomised block");
            const start = read(24);

            // The bytes that occur, in the order of the move to front list.
            const bytes = new Uint8Array(256);
            let used = 0;
            const ranges = read(16);
            for (let i = 0; i < 16; i++) {
                if (ranges & (0x8000 >> i)) {
                    const range = read(16);
                    for (let j = 0; j < 16; j++) {
                        if (range & (0x8000 >> j)) {
                            bytes[used++] = i * 16 + j;
                        }
                    }
                }
            }
            check(used, "no bytes");
            const endOfBlock = used + 1;

            const tables = read(3);
            check(tables >= 2 && tables <= MAX_TABLES, "number of tables");
            const selectorCount = read(15);
            const order = [0, 1, 2, 3, 4, 5];
            for (let i = 0; i < selectorCount; i++) {
                let at = 0;
                while (read(1)) {
                    check(++at < tables, "selector");
                }
                const [table] = order.splice(at, 1);
                order.unshift(table);
                selectors[i] = table;
            }

            fast.fill(0);
            for (let table = 0; table < tables; table++) {
                const lengths: number[] = [];
                let length = read(5);
                for (let symbol = 0; symbol <= endOfBlock; symbol++) {
                    while (read(1)) {
                        length += read(1) ? -1 : 1;
                    }
                    check(length > 0 && length <= MAX_CODE_BITS, "code length");
                    lengths.push(length);
                }
                setTable(table, lengths);
            }

            const counts = new Int32Array(257);
            let count = 0;
            let run = 0;
            let runBit = 1;
            let selector = 0;
            let left = 0;
            let table = 0;
            for (;;) {
                if (!left--) {
                    check(selector < selectorCount, "too few selectors");
                    table = selectors[selector++];
                    left = GROUP_SIZE - 1;
                }
                while (held < MAX_CODE_BITS) {
                    buffer = (buffer << 8) | compressed[pos++];
                    held += 8;
                }
                const peek = (buffer >>> (held - FAST_BITS)) & (FAST_SIZE - 1);
                let symbol = fast[table * FAST_SIZE + peek];
                if (symbol) {
                    held -= symbol & 15;
                    symbol >>= 4;
                } else {
                    const row = table * ROW;
                    let bits = FAST_BITS;
                    let code: number;
                    do {
                        check(++bits <= MAX_CODE_BITS, "code");
                        code = (buffer >>> (held - bits)) & ((1 << bits) - 1);
                    } while (code >= limit[row + bits]);
                    held -= bits;
                    symbol = symbols[table * MAX_SYMBOLS + offset[row + bits] + code];
                }

                // Symbols 0 and 1 are the digits of the length of a run of the first byte in the list.
                if (symbol < 2) {
                    run += runBit << symbol;
                    runBit <<= 1;
                    check(count + run <= BLOCK_SIZE, "block size");
                    continue;
                }
                if (run) {
                    block.fill(bytes[0], count, count + run);
                    counts[bytes[0] + 1] += run;
                    count += run;
                    run = 0;
                    runBit = 1;
                }
                if (symbol === endOfBlock) {
                    break;
                }
                check(count < BLOCK_SIZE, "block size");
                let at = symbol - 1;
                const byte = bytes[at];
                if (at > 16) {
                    bytes.copyWithin(1, 0, at);
                } else {
                    for (; at > 0; at--) {
                        bytes[at] = bytes[at - 1];
                    }
                }
                bytes[0] = byte;
                counts[byte + 1]++;
                block[count++] = byte;
            }
            check(start < count, "start of the block");

            // Undo the Burrows-Wheeler transform: each entry gets the place of the next one in its upper 24 bits.
            for (let i = 1; i < 257; i++) {
                counts[i] += counts[i - 1];
            }
            for (let i = 0; i < count; i++) {
                block[counts[block[i] & 0xff]++] |= i << 8;
            }

            // After 4 equal bytes comes the number of further ones.
            let next = block[start] >>> 8;
            let crc = -1;
            let last = -1;
            let same = 0;
            for (let i = 0; i < count; i++) {
                const byte = block[next] & 0xff;
                next = block[next] >>> 8;
                if (same === 4) {
                    for (let k = 0; k < byte; k++) {
                        crc = (crc << 8) ^ CRC_TABLE[(crc >>> 24) ^ last];
                        out[outPos++] = last;
                    }
                    same = 0;
                    continue;
                }
                same = byte === last ? same + 1 : 1;
                last = byte;
                crc = (crc << 8) ^ CRC_TABLE[(crc >>> 24) ^ byte];
                out[outPos++] = byte;
            }
            check(~crc === blockCrc, "checksum");
        }
        check(outPos === actualSize, `${outPos} bytes and not ${actualSize}`);
        return out;
    }
}
