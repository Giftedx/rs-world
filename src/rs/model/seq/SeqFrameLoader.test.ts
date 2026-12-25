import { gzipSync } from "zlib";

import { CacheIndexDat } from "../../cache/CacheIndex";
import { IndexType } from "../../cache/IndexType";
import { MemoryStore } from "../../cache/store/MemoryStore";
import { Sector } from "../../cache/store/Sector";
import { SectorCluster } from "../../cache/store/SectorCluster";
import { DatSeqFrameLoader } from "./SeqFrameLoader";

const FRAME_ID = 7;
const FRAME_LENGTH = 5;

// A frame map with one frame that moves one group by 3 along x.
const frameMap = [
    [0, 1, 0, FRAME_ID, 1], // the number of frames, then the id and the number of groups of each
    [1], // the axes that the group moves along
    [64 + 3],
    [FRAME_LENGTH],
    [1, 1, 1, 0], // the skeleton: one group of the type "translate" with one label
    [0, 3, 0, 1, 0, 1, 0, 1], // the sizes of the first four parts
].flat();
const packed = [...gzipSync(Uint8Array.from(frameMap))];

function animationIndex(archives: number[][]): CacheIndexDat {
    const index = new Uint8Array(archives.length * SectorCluster.SIZE);
    const data = new Uint8Array((archives.length + 1) * Sector.SIZE);
    archives.forEach((bytes, id) => {
        index.set([0, 0, bytes.length, 0, 0, id + 1], id * SectorCluster.SIZE);
        data.set(bytes, (id + 1) * Sector.SIZE + Sector.HEADER_SIZE);
    });
    const indexFiles: ArrayBuffer[] = [];
    indexFiles[IndexType.DAT.animations] = index.buffer;
    const store = new MemoryStore(data.buffer, indexFiles);
    return CacheIndexDat.fromStore(IndexType.DAT.animations, store, index.buffer);
}

test("an archive without data does not exist in a dat index", () => {
    const index = animationIndex([packed, []]);
    expect([0, 1, 2].map((id) => index.archiveExists(id))).toEqual([true, false, false]);
});

test("the log names a frame map with damaged data, and not one without data", () => {
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    const frames = DatSeqFrameLoader.load(animationIndex([[], [1, 2, 3], packed]));
    const lines = log.mock.calls.map(([line]) => line);
    log.mockRestore();
    expect(lines).toEqual(["Failed loading frame map 1"]);
    expect(frames.load(FRAME_ID)).toMatchObject({ frameLength: FRAME_LENGTH, transformX: [3] });
});
