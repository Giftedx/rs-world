import { ungzip } from "pako";

export class Gzip {
    static decompress(compressed: Uint8Array): Int8Array {
        return new Int8Array(ungzip(compressed).buffer);
    }
}
