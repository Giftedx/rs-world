import { act, fireEvent, render } from "@testing-library/react";

import { WorldMap } from "./WorldMap";

test("a center click stays on the camera tile after the map panel resizes", () => {
    let width = 600;
    let height = 400;
    let resize: ResizeObserverCallback;
    const disconnect = jest.fn();
    const original = Object.getOwnPropertyDescriptor(window, "ResizeObserver");
    Object.defineProperty(window, "ResizeObserver", {
        configurable: true,
        value: class {
            constructor(cb: ResizeObserverCallback) {
                resize = cb;
            }
            observe() {}
            disconnect = disconnect;
        },
    });
    const w = jest
        .spyOn(HTMLElement.prototype, "offsetWidth", "get")
        .mockImplementation(() => width);
    const h = jest
        .spyOn(HTMLElement.prototype, "offsetHeight", "get")
        .mockImplementation(() => height);
    try {
        const onDoubleClick = jest.fn();
        const { container, unmount } = render(
            <WorldMap
                getPosition={() => ({ x: 3200, y: 3400 })}
                loadMapImageUrl={() => undefined}
                onDoubleClick={onDoubleClick}
            />,
        );
        const clickCenter = () => {
            const event = new MouseEvent("dblclick", { bubbles: true });
            Object.defineProperties(event, {
                offsetX: { value: width / 2 },
                offsetY: { value: height / 2 },
            });
            fireEvent(container.querySelector(".worldmap-drag")!, event);
            expect(onDoubleClick).toHaveBeenLastCalledWith(3200.5, 3400.5, undefined);
        };
        clickCenter();
        width = 900;
        height = 580;
        act(() =>
            resize(
                [
                    {
                        borderBoxSize: [{ inlineSize: width, blockSize: height }],
                    } as unknown as ResizeObserverEntry,
                ],
                {} as ResizeObserver,
            ),
        );
        clickCenter();
        expect(onDoubleClick).toHaveBeenCalledTimes(2);
        unmount();
        expect(disconnect).toHaveBeenCalled();
    } finally {
        w.mockRestore();
        h.mockRestore();
        if (original) Object.defineProperty(window, "ResizeObserver", original);
        else Reflect.deleteProperty(window, "ResizeObserver");
    }
});
