import { mat4 } from "gl-matrix";

import { ByteBuffer } from "../../io/ByteBuffer";
import { SkeletalBone } from "./SkeletalBone";

test("a singular pose cannot reuse the previous pose's inverse", () => {
    const data = new ArrayBuffer(2 + 2 * 19 * 4);
    const view = new DataView(data);
    view.setInt16(0, -1);
    const first = mat4.fromYRotation(mat4.create(), 0.5);
    for (let i = 0; i < 16; i++) {
        view.setFloat32(2 + 4 * i, first[i]);
    }
    const bone = new SkeletalBone(2, new ByteBuffer(data), false);
    expect(Math.abs(bone.getRotation(0)[1])).toBeCloseTo(0.5);
    expect(bone.getRotation(1)[1]).toBeCloseTo(0);
    expect(mat4.equals(bone.getInvertedModelMatrix(0), mat4.create())).toBe(false);
    expect(mat4.equals(bone.getInvertedModelMatrix(1), mat4.create())).toBe(true);
    expect(bone.getInvertedModelMatrix(1)).toBe(bone.getInvertedModelMatrix(1));
});
