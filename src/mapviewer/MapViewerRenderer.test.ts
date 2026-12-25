import { Camera } from "./Camera";
import { InputManager } from "./InputManager";
import { MapViewerRenderer } from "./MapViewerRenderer";

class TestRenderer extends MapViewerRenderer {
    render() {}
}

function makeRenderer() {
    const inputManager = new InputManager();
    const camera = new Camera(3200, -10, 3200, 0, 0);
    const mapViewer = { workerPool: { size: 1 }, inputManager, camera, cameraSpeed: 1 };
    const renderer = new TestRenderer(mapViewer as any);
    inputManager.init(renderer.canvas);
    return { renderer, camera, canvas: renderer.canvas };
}

function press(canvas: HTMLCanvasElement, code: string, more: KeyboardEventInit = {}) {
    canvas.dispatchEvent(new KeyboardEvent("keydown", { code, ...more }));
}

test("the view has a name that says what the arrow keys do, and a role that lets them through", () => {
    const { canvas } = makeRenderer();
    expect(canvas.tabIndex).toBe(0);
    expect(canvas.getAttribute("role")).toBe("application");
    expect(canvas.getAttribute("aria-label")).toBe(
        "Live 3D view of the world. Arrow keys turn the camera.",
    );
});

test("the arrow keys turn the camera, Shift moves it faster and X slower", () => {
    const moved = (code: string, more?: KeyboardEventInit) => {
        const { renderer, camera, canvas } = makeRenderer();
        press(canvas, "KeyW", more);
        if (code) {
            press(canvas, code);
        }
        const from = camera.getPosZ();
        renderer.handleKeyInput(1000);
        return Math.abs(camera.getPosZ() - from);
    };
    const normal = moved("");
    expect(normal).toBeGreaterThan(0);
    expect(moved("", { shiftKey: true })).toBeCloseTo(normal * 10);
    expect(moved("KeyX")).toBeCloseTo(normal / 10);

    const { renderer, camera, canvas } = makeRenderer();
    press(canvas, "ArrowRight");
    const yaw = camera.yaw;
    renderer.handleKeyInput(100);
    expect(camera.yaw).not.toBe(yaw);
});
