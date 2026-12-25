import { InputManager, VIEW_KEYS } from "./InputManager";

function makeElement() {
    const el = document.createElement("canvas");
    el.getBoundingClientRect = () =>
        ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }) as DOMRect;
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

// Presses or releases a key on the view. True when the view keeps the key from the browser.
function key(
    el: HTMLElement,
    type: "keydown" | "keyup",
    code: string,
    more: KeyboardEventInit = {},
) {
    const event = new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...more });
    el.dispatchEvent(event);
    return event.defaultPrevented;
}

test("the view takes its camera keys and leaves every other key to the browser and the page", () => {
    const input = new InputManager();
    const el = makeElement();
    input.init(el);

    for (const code of VIEW_KEYS) {
        expect([code, key(el, "keydown", code)]).toEqual([code, true]);
        expect(input.isKeyDown(code)).toBe(true);
        key(el, "keyup", code);
        expect(input.isKeyDown(code)).toBe(false);
    }
    const others = ["Tab", "Escape", "Enter", "Space", "Slash", "Backspace", "PageDown", "Digit1"];
    for (let i = 1; i <= 12; i++) {
        others.push("F" + i);
    }
    for (const code of others) {
        expect([code, key(el, "keydown", code)]).toEqual([code, false]);
        expect([code, key(el, "keyup", code)]).toEqual([code, false]);
    }
    expect(key(el, "keydown", "Tab", { shiftKey: true })).toBe(false);
    // Ctrl+F finds, Ctrl+P prints, Alt+Left goes back: a camera key with a modifier is a shortcut.
    for (const modifier of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
        for (const code of VIEW_KEYS) {
            expect([code, key(el, "keydown", code, modifier)]).toEqual([code, false]);
            expect(input.isKeyDown(code)).toBe(false);
        }
    }

    input.cleanUp();
});

test("the view takes the focus that a page around it gives to the frame, and no other focus", () => {
    jest.useFakeTimers();
    const hasFocus = jest.spyOn(document, "hasFocus").mockReturnValue(true);
    const input = new InputManager();
    const el = makeElement();
    el.tabIndex = 0;
    const field = document.createElement("input");
    document.body.appendChild(el);
    document.body.appendChild(field);
    input.init(el);
    const focusWindow = () => {
        window.dispatchEvent(new FocusEvent("focus"));
        jest.runAllTimers();
        return document.activeElement;
    };
    try {
        // Tab or a click sets its element right after the event of the window.
        window.dispatchEvent(new FocusEvent("focus"));
        field.focus();
        jest.runAllTimers();
        expect(document.activeElement).toBe(field);
        field.blur();
        hasFocus.mockReturnValue(false);
        expect(focusWindow()).toBe(document.body);
        hasFocus.mockReturnValue(true);
        expect(focusWindow()).toBe(el);
    } finally {
        input.cleanUp();
        el.remove();
        field.remove();
        hasFocus.mockRestore();
        jest.useRealTimers();
    }
});

test("a held camera key ends with its keyup, with the focus, and with a press of Meta", () => {
    const input = new InputManager();
    const el = makeElement();
    input.init(el);

    key(el, "keydown", "KeyW", { shiftKey: true });
    expect(input.isKeyDown("KeyW") && input.isShiftDown()).toBe(true);
    // Ctrl went down in between: the keyup carries it.
    key(el, "keyup", "KeyW", { ctrlKey: true });
    expect(input.isKeyDown("KeyW") || input.isShiftDown()).toBe(false);

    key(el, "keydown", "ArrowLeft", { shiftKey: true });
    el.dispatchEvent(new FocusEvent("focusout"));
    expect(input.isKeyDown("ArrowLeft") || input.isShiftDown()).toBe(false);

    // macOS sends no keyup for a key that is released while Meta is held.
    key(el, "keydown", "ArrowLeft");
    key(el, "keydown", "MetaLeft", { metaKey: true });
    expect(input.isKeyDown("ArrowLeft")).toBe(false);

    input.cleanUp();
});
