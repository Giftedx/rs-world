import { Interactions } from "./Interactions";

function makeFakeGl(width = 800, height = 600) {
    let bufId = 0;
    let syncId = 0;
    const gl = {
        canvas: { width, height },
        PIXEL_PACK_BUFFER: 0x88eb,
        STREAM_READ: 0x88e1,
        SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
        WAIT_FAILED: 0x911d,
        TIMEOUT_EXPIRED: 0x911b,
        ALREADY_SIGNALED: 0x911a,
        createBuffer: jest.fn(() => ({ id: ++bufId })),
        bindBuffer: jest.fn(),
        bufferData: jest.fn(),
        readPixels: jest.fn(),
        fenceSync: jest.fn(() => ({ id: ++syncId })),
        clientWaitSync: jest.fn(() => 0x911a),
        deleteSync: jest.fn(),
        getBufferSubData: jest.fn(),
        deleteBuffer: jest.fn(),
    };
    return gl as unknown as WebGL2RenderingContext & typeof gl;
}

test("reuses one PBO across hover frames, with new storage for each read, and releases it in delete()", () => {
    const gl = makeFakeGl(800, 600);
    const inter = new Interactions(2);
    const hovered = new Set<number>();
    const closest = new Map<number, number[]>();

    inter.read(gl, 100, 100);
    expect(gl.createBuffer).toHaveBeenCalledTimes(1);
    expect(gl.bufferData).toHaveBeenCalledTimes(1);
    expect(gl.readPixels).toHaveBeenCalledTimes(1);

    expect(inter.check(gl, hovered, closest)).toBe(true);
    expect(gl.deleteBuffer).not.toHaveBeenCalled();

    // Second frame reuses the existing PBO instead of creating/destroying a buffer.
    inter.read(gl, 120, 120);
    expect(gl.createBuffer).toHaveBeenCalledTimes(1);
    // Chrome logs a warning for each read into storage that it has read back before.
    expect(gl.bufferData).toHaveBeenCalledTimes(2);
    expect(gl.readPixels).toHaveBeenCalledTimes(2);

    // Teardown releases both the in-flight sync and the persistent PBO.
    inter.delete(gl);
    expect(gl.deleteSync).toHaveBeenCalledTimes(2);
    expect(gl.deleteBuffer).toHaveBeenCalledTimes(1);
    expect(inter.pixelBuf).toBeNull();
    expect(inter.sync).toBeNull();
});

test("skips readPixels when mouse coordinates fall outside the canvas", () => {
    const gl = makeFakeGl(800, 600);
    const inter = new Interactions(2);

    inter.read(gl, 900, 100);
    inter.read(gl, 100, 700);
    inter.read(gl, -100, 100);
    expect(gl.createBuffer).not.toHaveBeenCalled();
    expect(gl.readPixels).not.toHaveBeenCalled();
    expect(gl.fenceSync).not.toHaveBeenCalled();
});
