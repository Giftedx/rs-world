import { InputManager } from "./InputManager";

function makeElement() {
    const el = document.createElement("canvas");
    el.getBoundingClientRect = () =>
        ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 } as DOMRect);
    return el;
}

test("re-initializing on a new element removes listeners from the previous element", () => {
    const input = new InputManager();
    const el1 = makeElement();
    const el2 = makeElement();

    input.init(el1);
    input.init(el2);

    el1.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: 50, clientY: 60 }));
    expect(input.isDragging()).toBe(false);

    el2.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: 50, clientY: 60 }));
    expect(input.isDragging()).toBe(true);

    input.cleanUp();
});

test("middle mouse release does not cancel an active left drag and resetMouse clears pan state", () => {
    const input = new InputManager();
    const el = makeElement();
    input.init(el);

    el.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: 100, clientY: 100 }));
    expect(input.isDragging()).toBe(true);

    el.dispatchEvent(new MouseEvent("mouseup", { button: 1, clientX: 100, clientY: 100 }));
    expect(input.isDragging()).toBe(true);

    el.dispatchEvent(new MouseEvent("mouseup", { button: 0, clientX: 100, clientY: 100 }));
    expect(input.isDragging()).toBe(false);

    el.dispatchEvent(new MouseEvent("mousedown", { button: 2, clientX: 100, clientY: 100 }));
    el.dispatchEvent(new MouseEvent("mousemove", { clientX: 130, clientY: 100 }));
    expect(input.getPanDeltaX()).toBe(30);

    input.resetMouse();
    expect(input.isPanning()).toBe(false);
    expect(input.getPanDeltaX()).toBe(0);

    input.cleanUp();
});
