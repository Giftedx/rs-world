import { plugin } from "bun";
import { expect, jest as bunJest, mock } from "bun:test";
import fs from "fs";
import path from "path";
import { TextDecoder, TextEncoder } from "util";

// Resolve Webpack-style `?url` imports and picogl's ESM entry cleanly under Bun.
const picoglEsm = path.resolve(
    import.meta.dir,
    "../node_modules/picogl/build/module/picogl.js",
);

const picoglMod = await import(picoglEsm);
const picoglDefault = picoglMod.default ?? picoglMod.PicoGL;
mock.module("picogl", () => ({
    __esModule: true,
    ...picoglDefault,
    PicoGL: picoglDefault,
    default: picoglDefault,
}));

function hoistJestMocksForBun(source: string): string {
    const mockCalls: string[] = [];
    const importStmts: string[] = [];

    // Extract top-level jest.mock(...) statements (tracking parens/braces/quotes).
    let i = 0;
    const len = source.length;
    const out: string[] = [];

    const skipString = (pos: number, quote: string): number => {
        pos++;
        while (pos < len) {
            if (source[pos] === "\\") {
                pos += 2;
                continue;
            }
            if (source[pos] === quote) return pos + 1;
            pos++;
        }
        return pos;
    };

    while (i < len) {
        // Match line-start `jest.mock(`
        if ((i === 0 || source[i - 1] === "\n") && source.startsWith("jest.mock(", i)) {
            let j = i + "jest.mock(".length;
            let depth = 1;
            while (j < len && depth > 0) {
                const ch = source[j];
                if (ch === '"' || ch === "'" || ch === "`") {
                    j = skipString(j, ch);
                    continue;
                }
                if (ch === "(") depth++;
                else if (ch === ")") depth--;
                j++;
            }
            if (source[j] === ";") j++;
            mockCalls.push(source.slice(i, j));
            out.push("");
            i = j;
            continue;
        }
        // Match line-start `import ... from "...";`
        if ((i === 0 || source[i - 1] === "\n") && source.startsWith("import ", i)) {
            const stmtMatch = source
                .slice(i)
                .match(/^import\s+([\s\S]*?)\s+from\s+(['"][^'"]+['"])\s*;?/);
            if (stmtMatch && !stmtMatch[1].startsWith("type ")) {
                const clause = stmtMatch[1].trim();
                const spec = stmtMatch[2];
                const defaultAndNamed = clause.match(
                    /^([A-Za-z_$][\w$]*)\s*,\s*\{([\s\S]*)\}$/,
                );
                const namedOnly = clause.match(/^\{([\s\S]*)\}$/);
                const namespaceOnly = clause.match(/^\*\s+as\s+([A-Za-z_$][\w$]*)$/);
                if (defaultAndNamed) {
                    const def = defaultAndNamed[1];
                    const named = defaultAndNamed[2].replace(/\bas\b/g, ":");
                    importStmts.push(`const { default: ${def}, ${named} } = await import(${spec});`);
                } else if (namedOnly) {
                    const named = namedOnly[1].replace(/\bas\b/g, ":");
                    importStmts.push(`const { ${named} } = await import(${spec});`);
                } else if (namespaceOnly) {
                    importStmts.push(`const ${namespaceOnly[1]} = await import(${spec});`);
                } else if (/^[A-Za-z_$][\w$]*$/.test(clause)) {
                    importStmts.push(`const ${clause} = (await import(${spec})).default;`);
                } else {
                    out.push(source.slice(i, i + stmtMatch[0].length));
                    i += stmtMatch[0].length;
                    continue;
                }
                i += stmtMatch[0].length;
                continue;
            }
        }
        const nl = source.indexOf("\n", i);
        if (nl === -1) {
            out.push(source.slice(i));
            break;
        }
        out.push(source.slice(i, nl + 1));
        i = nl + 1;
    }

    if (mockCalls.length === 0 || importStmts.length === 0) return source;
    return `${mockCalls.join("\n")}\n${importStmts.join("\n")}\n${out.join("")}`;
}

plugin({
    name: "rs-world-bun-test-loader",
    setup(build) {
        build.onLoad({ filter: /\.test\.tsx?$/ }, (args) => {
            const text = fs.readFileSync(args.path, "utf8");
            const loader = args.path.endsWith(".tsx") ? "tsx" : "ts";
            if (!text.includes("jest.mock(")) {
                return { contents: `${text}\nexport {};\n`, loader };
            }
            const transformed = hoistJestMocksForBun(text);
            const hasModuleSyntax = /^\s*(import|export)\s/m.test(transformed);
            return {
                contents: hasModuleSyntax ? transformed : `${transformed}\nexport {};\n`,
                loader,
            };
        });
        build.onResolve({ filter: /\?url$/ }, (args) => ({
            path: args.path,
            namespace: "rs-world-url",
        }));
        build.onLoad({ filter: /.*/, namespace: "rs-world-url" }, (args) => {
            const cleanPath = args.path.replace(/\?url$/, "");
            const basename = cleanPath.split(/[\\/]/).pop() ?? cleanPath;
            return {
                contents: `export default "/static/media/${basename}";`,
                loader: "js",
            };
        });
        build.onLoad({ filter: /\?url$/ }, (args) => {
            const cleanPath = args.path.replace(/\?url$/, "");
            const basename = cleanPath.split(/[\\/]/).pop() ?? cleanPath;
            return {
                contents: `export default "/static/media/${basename}";`,
                loader: "js",
            };
        });
    },
});

// Ensure TextEncoder/TextDecoder exist globally.
if (!(globalThis as any).TextEncoder) {
    (globalThis as any).TextEncoder = TextEncoder;
}
if (!(globalThis as any).TextDecoder) {
    (globalThis as any).TextDecoder = TextDecoder;
}

// ---------- Minimal zero-dependency DOM / EventTarget shim ----------

const NODE_TYPE = {
    ELEMENT_NODE: 1,
    TEXT_NODE: 3,
    COMMENT_NODE: 8,
    DOCUMENT_NODE: 9,
    DOCUMENT_TYPE_NODE: 10,
    DOCUMENT_FRAGMENT_NODE: 11,
};

type ListenerEntry = {
    cb: (ev: any) => void;
    capture: boolean;
    once: boolean;
    passive: boolean;
    orig: any;
};

class ShimEvent {
    type: string;
    bubbles: boolean;
    cancelable: boolean;
    composed: boolean;
    defaultPrevented = false;
    cancelBubble = false;
    returnValue = true;
    target: any = null;
    srcElement: any = null;
    currentTarget: any = null;
    eventPhase = 0;
    timeStamp = Date.now();
    isTrusted = false;
    _stopped = false;
    _stoppedImmediate = false;

    constructor(type: string, init: EventInit = {}) {
        this.type = String(type);
        this.bubbles = Boolean(init.bubbles);
        this.cancelable = Boolean(init.cancelable);
        this.composed = Boolean(init.composed);
    }

    initEvent(type: string, bubbles = false, cancelable = false): void {
        this.type = String(type);
        this.bubbles = Boolean(bubbles);
        this.cancelable = Boolean(cancelable);
    }

    preventDefault(): void {
        if (this.cancelable) {
            this.defaultPrevented = true;
            this.returnValue = false;
        }
    }

    stopPropagation(): void {
        this._stopped = true;
        this.cancelBubble = true;
    }

    stopImmediatePropagation(): void {
        this._stopped = true;
        this._stoppedImmediate = true;
        this.cancelBubble = true;
    }

    composedPath(): any[] {
        const path: any[] = [];
        let cur = this.target;
        while (cur) {
            path.push(cur);
            cur = cur.parentNode ?? (cur === documentObj ? windowObj : null);
        }
        return path;
    }
}

class ShimCustomEvent extends ShimEvent {
    detail: any;
    constructor(type: string, init: CustomEventInit = {}) {
        super(type, init);
        this.detail = init.detail ?? null;
    }
}

class ShimUIEvent extends ShimEvent {
    view: any;
    detail: number;
    constructor(type: string, init: UIEventInit = {}) {
        super(type, init);
        this.view = init.view ?? null;
        this.detail = init.detail ?? 0;
    }
}

class ShimMouseEvent extends ShimUIEvent {
    button: number;
    buttons: number;
    clientX: number;
    clientY: number;
    pageX: number;
    pageY: number;
    screenX: number;
    screenY: number;
    offsetX: number;
    offsetY: number;
    movementX: number;
    movementY: number;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    relatedTarget: any;

    constructor(type: string, init: MouseEventInit = {}) {
        super(type, init);
        this.button = init.button ?? 0;
        this.buttons = init.buttons ?? 0;
        this.clientX = init.clientX ?? 0;
        this.clientY = init.clientY ?? 0;
        this.pageX = (init as any).pageX ?? this.clientX;
        this.pageY = (init as any).pageY ?? this.clientY;
        this.screenX = init.screenX ?? this.clientX;
        this.screenY = init.screenY ?? this.clientY;
        this.offsetX = (init as any).offsetX ?? this.clientX;
        this.offsetY = (init as any).offsetY ?? this.clientY;
        this.movementX = init.movementX ?? 0;
        this.movementY = init.movementY ?? 0;
        this.ctrlKey = Boolean(init.ctrlKey);
        this.shiftKey = Boolean(init.shiftKey);
        this.altKey = Boolean(init.altKey);
        this.metaKey = Boolean(init.metaKey);
        this.relatedTarget = init.relatedTarget ?? null;
    }
}

class ShimWheelEvent extends ShimMouseEvent {
    deltaX: number;
    deltaY: number;
    deltaZ: number;
    deltaMode: number;
    constructor(type: string, init: WheelEventInit = {}) {
        super(type, init);
        this.deltaX = init.deltaX ?? 0;
        this.deltaY = init.deltaY ?? 0;
        this.deltaZ = init.deltaZ ?? 0;
        this.deltaMode = init.deltaMode ?? 0;
    }
}

class ShimKeyboardEvent extends ShimUIEvent {
    key: string;
    code: string;
    location: number;
    repeat: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    keyCode: number;
    which: number;

    constructor(type: string, init: KeyboardEventInit = {}) {
        super(type, init);
        this.key = init.key ?? "";
        this.code = init.code ?? "";
        this.location = init.location ?? 0;
        this.repeat = Boolean(init.repeat);
        this.ctrlKey = Boolean(init.ctrlKey);
        this.shiftKey = Boolean(init.shiftKey);
        this.altKey = Boolean(init.altKey);
        this.metaKey = Boolean(init.metaKey);
        this.keyCode = init.keyCode ?? 0;
        this.which = init.which ?? this.keyCode;
    }
}

class ShimTouchEvent extends ShimUIEvent {
    touches: any[];
    targetTouches: any[];
    changedTouches: any[];
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;

    constructor(type: string, init: TouchEventInit = {}) {
        super(type, init);
        this.touches = (init.touches as any[]) ?? [];
        this.targetTouches = (init.targetTouches as any[]) ?? [];
        this.changedTouches = (init.changedTouches as any[]) ?? [];
        this.ctrlKey = Boolean(init.ctrlKey);
        this.shiftKey = Boolean(init.shiftKey);
        this.altKey = Boolean(init.altKey);
        this.metaKey = Boolean(init.metaKey);
    }
}

class ShimFocusEvent extends ShimUIEvent {
    relatedTarget: any;
    constructor(type: string, init: FocusEventInit = {}) {
        super(type, init);
        this.relatedTarget = init.relatedTarget ?? null;
    }
}

class ShimMessageEvent extends ShimEvent {
    data: any;
    origin: string;
    source: any;
    constructor(type: string, init: MessageEventInit = {}) {
        super(type, init);
        this.data = init.data;
        this.origin = init.origin ?? "";
        this.source = init.source ?? null;
    }
}

function invokeListeners(target: any, type: string, event: any, capturePhase: boolean): void {
    const map: Map<string, ListenerEntry[]> | undefined = target._listeners;
    if (!map) return;
    const list = map.get(type);
    if (!list || list.length === 0) return;
    const snapshot = list.slice();
    for (const entry of snapshot) {
        if (entry.capture !== capturePhase) continue;
        if (entry.once) {
            target.removeEventListener(type, entry.orig, { capture: entry.capture });
        }
        event.currentTarget = target;
        if (typeof entry.cb === "function") {
            entry.cb.call(target, event);
        } else if (entry.cb && typeof (entry.cb as any).handleEvent === "function") {
            (entry.cb as any).handleEvent(event);
        }
        if (event._stoppedImmediate) return;
    }
}

class ShimEventTarget {
    _listeners = new Map<string, ListenerEntry[]>();

    addEventListener(type: string, listener: any, options?: boolean | AddEventListenerOptions): void {
        if (!listener) return;
        const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
        const once = typeof options === "object" && Boolean(options?.once);
        const passive = typeof options === "object" && Boolean(options?.passive);
        let list = this._listeners.get(type);
        if (!list) {
            list = [];
            this._listeners.set(type, list);
        }
        if (list.some((e) => e.orig === listener && e.capture === capture)) return;
        list.push({ cb: listener, capture, once, passive, orig: listener });
    }

    removeEventListener(
        type: string,
        listener: any,
        options?: boolean | EventListenerOptions,
    ): void {
        const list = this._listeners.get(type);
        if (!list) return;
        const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
        const idx = list.findIndex((e) => e.orig === listener && e.capture === capture);
        if (idx !== -1) list.splice(idx, 1);
    }

    dispatchEvent(event: any): boolean {
        if (!event || !event.type) return true;
        event.target = this;
        event.srcElement = this;

        const path: any[] = [];
        let cur: any = this;
        while (cur) {
            path.push(cur);
            if (cur.parentNode) {
                cur = cur.parentNode;
            } else if (cur === documentObj) {
                cur = windowObj;
            } else {
                cur = null;
            }
        }

        // Capture phase (top -> target parent)
        event.eventPhase = 1;
        for (let i = path.length - 1; i > 0; i--) {
            invokeListeners(path[i], event.type, event, true);
            if (event._stopped) break;
        }

        // Target phase
        if (!event._stopped) {
            event.eventPhase = 2;
            invokeListeners(this, event.type, event, true);
            if (!event._stoppedImmediate) {
                invokeListeners(this, event.type, event, false);
            }
        }

        // Bubble phase
        if (!event._stopped && event.bubbles) {
            event.eventPhase = 3;
            for (let i = 1; i < path.length; i++) {
                invokeListeners(path[i], event.type, event, false);
                if (event._stopped) break;
            }
        }

        event.eventPhase = 0;
        event.currentTarget = null;
        return !event.defaultPrevented;
    }
}

// ---------- MutationObserver microtask notifier ----------

const activeObservers = new Set<ShimMutationObserver>();
let mutationFlushQueued = false;

function scheduleMutationFlush(): void {
    if (mutationFlushQueued || activeObservers.size === 0) return;
    mutationFlushQueued = true;
    queueMicrotask(() => {
        mutationFlushQueued = false;
        for (const obs of Array.from(activeObservers)) {
            obs._flush();
        }
    });
}

function notifyMutation(
    target: ShimNode,
    type: "childList" | "attributes" | "characterData",
    attributeName: string | null = null,
): void {
    if (activeObservers.size === 0) return;
    let notified = false;
    for (const obs of activeObservers) {
        if (obs._matches(target, type)) {
            obs._queue.push({
                type,
                target,
                addedNodes: [],
                removedNodes: [],
                previousSibling: null,
                nextSibling: null,
                attributeName,
                attributeNamespace: null,
                oldValue: null,
            });
            notified = true;
        }
    }
    if (notified) scheduleMutationFlush();
}

class ShimMutationObserver {
    _cb: MutationCallback;
    _targets: Array<{ node: any; opts: MutationObserverInit }> = [];
    _queue: any[] = [];

    constructor(cb: MutationCallback) {
        this._cb = cb;
    }

    observe(target: any, options: MutationObserverInit = {}): void {
        this._targets.push({ node: target, opts: options });
        activeObservers.add(this);
    }

    disconnect(): void {
        this._targets = [];
        this._queue = [];
        activeObservers.delete(this);
    }

    takeRecords(): any[] {
        const out = this._queue;
        this._queue = [];
        return out;
    }

    _matches(target: any, type: "childList" | "attributes" | "characterData"): boolean {
        for (const { node, opts } of this._targets) {
            const matchesType =
                (type === "childList" && opts.childList) ||
                (type === "attributes" && opts.attributes) ||
                (type === "characterData" && opts.characterData);
            if (!matchesType) continue;
            if (target === node) return true;
            if (opts.subtree && node.contains && node.contains(target)) return true;
        }
        return false;
    }

    _flush(): void {
        if (this._queue.length === 0) return;
        const records = this._queue;
        this._queue = [];
        this._cb(records, this as any);
    }
}

class ShimResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
}

// ---------- CSS selector matching ----------

function matchSimpleSelector(el: any, sel: string): boolean {
    if (!el || el.nodeType !== NODE_TYPE.ELEMENT_NODE) return false;
    sel = sel.trim();
    if (!sel || sel === "*") return true;

    let i = 0;
    const tag = el.tagName?.toLowerCase() ?? "";
    const len = sel.length;

    while (i < len) {
        const ch = sel[i];
        if (ch === "#") {
            let j = i + 1;
            while (j < len && /[a-zA-Z0-9_-]/.test(sel[j])) j++;
            if (el.id !== sel.slice(i + 1, j)) return false;
            i = j;
        } else if (ch === ".") {
            let j = i + 1;
            while (j < len && /[a-zA-Z0-9_-]/.test(sel[j])) j++;
            const cls = sel.slice(i + 1, j);
            if (!el.classList.contains(cls)) return false;
            i = j;
        } else if (ch === "[") {
            const close = sel.indexOf("]", i + 1);
            if (close === -1) return false;
            const expr = sel.slice(i + 1, close).trim();
            const eq = expr.indexOf("=");
            if (eq === -1) {
                if (!el.hasAttribute(expr)) return false;
            } else {
                const name = expr.slice(0, eq).trim();
                let val = expr.slice(eq + 1).trim();
                if (
                    (val.startsWith('"') && val.endsWith('"')) ||
                    (val.startsWith("'") && val.endsWith("'"))
                ) {
                    val = val.slice(1, -1);
                }
                if (name.endsWith("^")) {
                    const attr = el.getAttribute(name.slice(0, -1).trim()) ?? "";
                    if (!attr.startsWith(val)) return false;
                } else if (name.endsWith("$")) {
                    const attr = el.getAttribute(name.slice(0, -1).trim()) ?? "";
                    if (!attr.endsWith(val)) return false;
                } else if (name.endsWith("*")) {
                    const attr = el.getAttribute(name.slice(0, -1).trim()) ?? "";
                    if (!attr.includes(val)) return false;
                } else if (name.endsWith("~")) {
                    const attr = el.getAttribute(name.slice(0, -1).trim()) ?? "";
                    if (!attr.split(/\s+/).includes(val)) return false;
                } else if (el.getAttribute(name) !== val) {
                    return false;
                }
            }
            i = close + 1;
        } else if (ch === ":") {
            let j = i + 1;
            while (j < len && /[a-zA-Z0-9_-]/.test(sel[j])) j++;
            const pseudo = sel.slice(i + 1, j);
            if (sel[j] === "(") {
                let depth = 1;
                j++;
                const argStart = j;
                while (j < len && depth > 0) {
                    if (sel[j] === "(") depth++;
                    else if (sel[j] === ")") depth--;
                    j++;
                }
                const arg = sel.slice(argStart, j - 1);
                if (pseudo === "not") {
                    if (matchSelector(el, arg)) return false;
                }
            } else if (pseudo === "disabled") {
                if (!el.hasAttribute("disabled")) return false;
            } else if (pseudo === "checked") {
                if (!el.checked && !el.hasAttribute("checked")) return false;
            } else if (pseudo === "focus") {
                if (documentObj.activeElement !== el) return false;
            }
            i = j;
        } else if (/[a-zA-Z0-9_-]/.test(ch)) {
            let j = i + 1;
            while (j < len && /[a-zA-Z0-9_-]/.test(sel[j])) j++;
            const wantTag = sel.slice(i, j).toLowerCase();
            if (wantTag !== "*" && tag !== wantTag) return false;
            i = j;
        } else {
            i++;
        }
    }
    return true;
}

function splitSelectorList(selectors: string): string[] {
    const out: string[] = [];
    let cur = "";
    let depth = 0;
    let inQuote: string | null = null;
    for (let i = 0; i < selectors.length; i++) {
        const ch = selectors[i];
        if (inQuote) {
            cur += ch;
            if (ch === inQuote) inQuote = null;
        } else if (ch === '"' || ch === "'") {
            inQuote = ch;
            cur += ch;
        } else if (ch === "(" || ch === "[") {
            depth++;
            cur += ch;
        } else if (ch === ")" || ch === "]") {
            depth = Math.max(0, depth - 1);
            cur += ch;
        } else if (ch === "," && depth === 0) {
            out.push(cur.trim());
            cur = "";
        } else {
            cur += ch;
        }
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

function matchCompound(el: any, selector: string): boolean {
    const parts = selector
        .trim()
        .split(/\s*(>)\s*|\s+/)
        .filter(Boolean);
    if (parts.length === 0) return false;
    let idx = parts.length - 1;
    if (!matchSimpleSelector(el, parts[idx])) return false;
    idx--;
    let cur: any = el.parentElement;
    while (idx >= 0) {
        if (parts[idx] === ">") {
            idx--;
            if (idx < 0 || !cur || !matchSimpleSelector(cur, parts[idx])) return false;
            cur = cur.parentElement;
            idx--;
        } else {
            let matched = false;
            while (cur) {
                if (matchSimpleSelector(cur, parts[idx])) {
                    matched = true;
                    cur = cur.parentElement;
                    break;
                }
                cur = cur.parentElement;
            }
            if (!matched) return false;
            idx--;
        }
    }
    return true;
}

function matchSelector(el: any, selectors: string): boolean {
    return splitSelectorList(selectors).some((part) => matchCompound(el, part));
}

function queryAllIn(root: any, selectors: string): ShimElement[] {
    const result: ShimElement[] = [];
    const visit = (node: any) => {
        const children = node.childNodes;
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            if (child.nodeType === NODE_TYPE.ELEMENT_NODE) {
                if (matchSelector(child, selectors)) result.push(child);
                visit(child);
            }
        }
    };
    visit(root);
    return result;
}

// ---------- DOM Nodes ----------

class ShimNode extends ShimEventTarget {
    nodeType = 0;
    nodeName = "";
    parentNode: any = null;
    childNodes: ShimNode[] = [];
    ownerDocument: any = null;

    get parentElement(): ShimElement | null {
        return this.parentNode && this.parentNode.nodeType === NODE_TYPE.ELEMENT_NODE
            ? this.parentNode
            : null;
    }

    get firstChild(): ShimNode | null {
        return this.childNodes[0] ?? null;
    }

    get lastChild(): ShimNode | null {
        return this.childNodes[this.childNodes.length - 1] ?? null;
    }

    get previousSibling(): ShimNode | null {
        if (!this.parentNode) return null;
        const idx = this.parentNode.childNodes.indexOf(this);
        return idx > 0 ? this.parentNode.childNodes[idx - 1] : null;
    }

    get nextSibling(): ShimNode | null {
        if (!this.parentNode) return null;
        const idx = this.parentNode.childNodes.indexOf(this);
        return idx >= 0 && idx < this.parentNode.childNodes.length - 1
            ? this.parentNode.childNodes[idx + 1]
            : null;
    }

    get isConnected(): boolean {
        let cur: any = this;
        while (cur) {
            if (cur === documentObj) return true;
            cur = cur.parentNode;
        }
        return false;
    }

    get textContent(): string {
        return this.childNodes.map((c) => c.textContent).join("");
    }

    set textContent(value: string) {
        while (this.childNodes.length > 0) {
            this.removeChild(this.childNodes[this.childNodes.length - 1]);
        }
        if (value !== "" && value != null) {
            this.appendChild(documentObj.createTextNode(String(value)));
        }
    }

    getRootNode(): any {
        let cur: any = this;
        while (cur.parentNode) cur = cur.parentNode;
        return cur;
    }

    contains(other: any): boolean {
        if (!other) return false;
        let cur: any = other;
        while (cur) {
            if (cur === this) return true;
            cur = cur.parentNode;
        }
        return false;
    }

    compareDocumentPosition(other: any): number {
        if (this === other) return 0;
        if (this.contains(other)) return 16 | 4;
        if (other?.contains?.(this)) return 8 | 2;
        return 4;
    }

    hasChildNodes(): boolean {
        return this.childNodes.length > 0;
    }

    appendChild<T extends ShimNode>(child: T): T {
        return this.insertBefore(child, null);
    }

    insertBefore<T extends ShimNode>(child: T, ref: ShimNode | null): T {
        if (child.nodeType === NODE_TYPE.DOCUMENT_FRAGMENT_NODE) {
            const kids = child.childNodes.slice();
            for (const k of kids) {
                this.insertBefore(k, ref);
            }
            return child;
        }
        if (child.parentNode) {
            child.parentNode.removeChild(child);
        }
        child.parentNode = this;
        child.ownerDocument = this.nodeType === NODE_TYPE.DOCUMENT_NODE ? this : this.ownerDocument;
        if (ref) {
            const idx = this.childNodes.indexOf(ref);
            if (idx >= 0) {
                this.childNodes.splice(idx, 0, child);
            } else {
                this.childNodes.push(child);
            }
        } else {
            this.childNodes.push(child);
        }
        notifyMutation(this, "childList");
        return child;
    }

    removeChild<T extends ShimNode>(child: T): T {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) {
            this.childNodes.splice(idx, 1);
            child.parentNode = null;
            notifyMutation(this, "childList");
        }
        return child;
    }

    replaceChild<T extends ShimNode>(newChild: ShimNode, oldChild: T): T {
        this.insertBefore(newChild, oldChild);
        return this.removeChild(oldChild);
    }

    remove(): void {
        if (this.parentNode) {
            this.parentNode.removeChild(this);
        }
    }

    cloneNode(deep = false): ShimNode {
        const copy = new ShimNode();
        copy.nodeType = this.nodeType;
        copy.nodeName = this.nodeName;
        copy.ownerDocument = this.ownerDocument;
        if (deep) {
            for (const c of this.childNodes) copy.appendChild(c.cloneNode(true));
        }
        return copy;
    }
}

class ShimCharacterData extends ShimNode {
    _data: string;
    constructor(data: string) {
        super();
        this._data = String(data ?? "");
    }
    get data(): string {
        return this._data;
    }
    set data(val: string) {
        this._data = String(val ?? "");
        notifyMutation(this, "characterData");
    }
    get nodeValue(): string {
        return this._data;
    }
    set nodeValue(val: string) {
        this.data = val;
    }
    get textContent(): string {
        return this._data;
    }
    set textContent(val: string) {
        this.data = val;
    }
    get length(): number {
        return this._data.length;
    }
}

class ShimText extends ShimCharacterData {
    nodeType = NODE_TYPE.TEXT_NODE;
    nodeName = "#text";
    cloneNode(): ShimText {
        const t = new ShimText(this._data);
        t.ownerDocument = this.ownerDocument;
        return t;
    }
}

class ShimComment extends ShimCharacterData {
    nodeType = NODE_TYPE.COMMENT_NODE;
    nodeName = "#comment";
    cloneNode(): ShimComment {
        const c = new ShimComment(this._data);
        c.ownerDocument = this.ownerDocument;
        return c;
    }
}

class ShimDocumentFragment extends ShimNode {
    nodeType = NODE_TYPE.DOCUMENT_FRAGMENT_NODE;
    nodeName = "#document-fragment";
    querySelector(sel: string): ShimElement | null {
        return queryAllIn(this, sel)[0] ?? null;
    }
    querySelectorAll(sel: string): ShimElement[] {
        return queryAllIn(this, sel);
    }
}

class ShimDOMTokenList {
    private el: ShimElement;
    constructor(el: ShimElement) {
        this.el = el;
    }
    private getList(): string[] {
        const raw = this.el.getAttribute("class") ?? "";
        return raw ? raw.trim().split(/\s+/).filter(Boolean) : [];
    }
    private setList(list: string[]): void {
        this.el.setAttribute("class", list.join(" "));
    }
    add(...tokens: string[]): void {
        const list = this.getList();
        for (const t of tokens) {
            if (t && !list.includes(t)) list.push(t);
        }
        this.setList(list);
    }
    remove(...tokens: string[]): void {
        const set = new Set(tokens);
        this.setList(this.getList().filter((t) => !set.has(t)));
    }
    contains(token: string): boolean {
        return this.getList().includes(token);
    }
    toggle(token: string, force?: boolean): boolean {
        const has = this.contains(token);
        const shouldAdd = force !== undefined ? force : !has;
        if (shouldAdd) this.add(token);
        else this.remove(token);
        return shouldAdd;
    }
    get length(): number {
        return this.getList().length;
    }
    get value(): string {
        return this.el.getAttribute("class") ?? "";
    }
    toString(): string {
        return this.value;
    }
}

function createStyleProxy(): any {
    const map = new Map<string, string>();
    const normalize = (prop: string) =>
        prop.startsWith("--") ? prop : prop.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
    return new Proxy(
        {
            setProperty(name: string, value: string) {
                map.set(normalize(name), String(value ?? ""));
            },
            getPropertyValue(name: string) {
                return map.get(normalize(name)) ?? "";
            },
            removeProperty(name: string) {
                const k = normalize(name);
                const prev = map.get(k) ?? "";
                map.delete(k);
                return prev;
            },
            get cssText() {
                return Array.from(map.entries())
                    .map(([k, v]) => `${k}: ${v};`)
                    .join(" ");
            },
            set cssText(val: string) {
                map.clear();
                for (const part of String(val ?? "").split(";")) {
                    const idx = part.indexOf(":");
                    if (idx > 0) {
                        map.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
                    }
                }
            },
        },
        {
            get(target: any, prop: string | symbol) {
                if (typeof prop === "symbol" || prop in target) return target[prop];
                return map.get(normalize(prop)) ?? "";
            },
            set(target: any, prop: string | symbol, value: any) {
                if (typeof prop === "symbol" || prop === "cssText") {
                    target[prop as any] = value;
                    return true;
                }
                if (value === "" || value == null) map.delete(normalize(prop));
                else map.set(normalize(prop), String(value));
                return true;
            },
        },
    );
}

class ShimElement extends ShimNode {
    nodeType = NODE_TYPE.ELEMENT_NODE;
    tagName: string;
    namespaceURI: string;
    _attrs = new Map<string, string>();
    style = createStyleProxy();
    classList: ShimDOMTokenList;
    dataset: Record<string, string>;
    value = "";
    checked = false;
    disabled = false;
    tabIndex = 0;

    constructor(tagName: string, namespaceURI = "http://www.w3.org/1999/xhtml") {
        super();
        this.tagName =
            namespaceURI === "http://www.w3.org/1999/xhtml" ? tagName.toUpperCase() : tagName;
        this.nodeName = this.tagName;
        this.namespaceURI = namespaceURI;
        this.classList = new ShimDOMTokenList(this);
        const self = this;
        this.dataset = new Proxy({} as Record<string, string>, {
            get(_t, prop) {
                if (typeof prop !== "string") return undefined as any;
                const attr = "data-" + prop.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
                return self.getAttribute(attr) ?? undefined;
            },
            set(_t, prop, val) {
                if (typeof prop !== "string") return true;
                const attr = "data-" + prop.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
                self.setAttribute(attr, String(val));
                return true;
            },
            deleteProperty(_t, prop) {
                if (typeof prop !== "string") return true;
                const attr = "data-" + prop.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
                self.removeAttribute(attr);
                return true;
            },
        });
    }

    get localName(): string {
        return this.tagName.toLowerCase();
    }

    get id(): string {
        return this.getAttribute("id") ?? "";
    }
    set id(v: string) {
        this.setAttribute("id", String(v));
    }

    get className(): string {
        return this.getAttribute("class") ?? "";
    }
    set className(v: string) {
        this.setAttribute("class", String(v));
    }

    get children(): ShimElement[] {
        return this.childNodes.filter(
            (c) => c.nodeType === NODE_TYPE.ELEMENT_NODE,
        ) as ShimElement[];
    }

    get firstElementChild(): ShimElement | null {
        return this.children[0] ?? null;
    }

    get lastElementChild(): ShimElement | null {
        const ch = this.children;
        return ch[ch.length - 1] ?? null;
    }

    getAttribute(name: string): string | null {
        const k = name.toLowerCase();
        return this._attrs.has(k) ? this._attrs.get(k)! : null;
    }

    setAttribute(name: string, value: string): void {
        const k = name.toLowerCase();
        this._attrs.set(k, String(value));
        notifyMutation(this, "attributes", k);
    }

    setAttributeNS(_ns: string | null, name: string, value: string): void {
        this.setAttribute(name, value);
    }

    removeAttribute(name: string): void {
        const k = name.toLowerCase();
        this._attrs.delete(k);
        notifyMutation(this, "attributes", k);
    }

    removeAttributeNS(_ns: string | null, name: string): void {
        this.removeAttribute(name);
    }

    hasAttribute(name: string): boolean {
        return this._attrs.has(name.toLowerCase());
    }

    get attributes(): Array<{ name: string; value: string }> {
        return Array.from(this._attrs.entries()).map(([name, value]) => ({ name, value }));
    }

    get innerHTML(): string {
        return this.textContent;
    }

    set innerHTML(val: string) {
        while (this.childNodes.length > 0) {
            this.removeChild(this.childNodes[this.childNodes.length - 1]);
        }
        const s = String(val ?? "");
        if (s !== "") {
            this.appendChild(documentObj.createTextNode(s));
        }
    }

    get outerHTML(): string {
        const tag = this.localName;
        const attrs = Array.from(this._attrs.entries())
            .map(([k, v]) => ` ${k}="${v}"`)
            .join("");
        return `<${tag}${attrs}>${this.textContent}</${tag}>`;
    }

    getBoundingClientRect(): DOMRect {
        return {
            x: 0,
            y: 0,
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            width: 0,
            height: 0,
            toJSON() {
                return this;
            },
        } as DOMRect;
    }

    matches(selector: string): boolean {
        return matchSelector(this, selector);
    }

    closest(selector: string): ShimElement | null {
        let cur: any = this;
        while (cur && cur.nodeType === NODE_TYPE.ELEMENT_NODE) {
            if (matchSelector(cur, selector)) return cur;
            cur = cur.parentElement;
        }
        return null;
    }

    querySelector(selector: string): ShimElement | null {
        return queryAllIn(this, selector)[0] ?? null;
    }

    querySelectorAll(selector: string): ShimElement[] {
        return queryAllIn(this, selector);
    }

    getElementsByTagName(tagName: string): ShimElement[] {
        const lower = tagName.toLowerCase();
        return queryAllIn(this, lower === "*" ? "*" : lower);
    }

    getElementsByClassName(names: string): ShimElement[] {
        const cls = names
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map((c) => "." + c)
            .join("");
        return cls ? queryAllIn(this, cls) : [];
    }

    focus(): void {
        documentObj.activeElement = this;
    }

    blur(): void {
        if (documentObj.activeElement === this) {
            documentObj.activeElement = documentObj.body;
        }
    }

    click(): void {
        this.dispatchEvent(new ShimMouseEvent("click", { bubbles: true, cancelable: true }));
    }

    scrollIntoView(): void {}

    getContext(): any {
        return null;
    }

    cloneNode(deep = false): ShimElement {
        const el = new ShimElement(this.tagName, this.namespaceURI);
        el.ownerDocument = this.ownerDocument;
        for (const [k, v] of this._attrs) el._attrs.set(k, v);
        if (deep) {
            for (const c of this.childNodes) el.appendChild(c.cloneNode(true));
        }
        return el;
    }
}

class ShimHTMLElement extends ShimElement {
    width = 0;
    height = 0;
}

class ShimHTMLCanvasElement extends ShimHTMLElement {
    width = 300;
    height = 150;
}

class ShimSVGElement extends ShimElement {
    constructor(tagName: string) {
        super(tagName, "http://www.w3.org/2000/svg");
    }
}

// ---------- Location & History ----------

function makeLocation(initialHref = "http://localhost/") {
    let parsed = new URL(initialHref);
    return {
        get href() {
            return parsed.href;
        },
        set href(v: string) {
            parsed = new URL(v, parsed.href);
        },
        get origin() {
            return parsed.origin;
        },
        get protocol() {
            return parsed.protocol;
        },
        get host() {
            return parsed.host;
        },
        get hostname() {
            return parsed.hostname;
        },
        get port() {
            return parsed.port;
        },
        get pathname() {
            return parsed.pathname;
        },
        set pathname(v: string) {
            parsed.pathname = v;
        },
        get search() {
            return parsed.search;
        },
        set search(v: string) {
            parsed.search = v;
        },
        get hash() {
            return parsed.hash;
        },
        set hash(v: string) {
            parsed.hash = v;
        },
        assign(u: string) {
            parsed = new URL(u, parsed.href);
        },
        replace(u: string) {
            parsed = new URL(u, parsed.href);
        },
        reload() {},
        toString() {
            return parsed.href;
        },
    };
}

const locationObj = makeLocation("http://localhost/");

const historyObj = {
    state: null as any,
    length: 1,
    replaceState(state: any, _title: string, url?: string | URL | null) {
        this.state = state;
        if (url != null) {
            locationObj.href = new URL(String(url), locationObj.href).href;
        }
    },
    pushState(state: any, _title: string, url?: string | URL | null) {
        this.state = state;
        this.length++;
        if (url != null) {
            locationObj.href = new URL(String(url), locationObj.href).href;
        }
    },
    back() {},
    forward() {},
    go() {},
};

// ---------- Document & Window (= globalThis) ----------

class ShimDocument extends ShimNode {
    nodeType = NODE_TYPE.DOCUMENT_NODE;
    nodeName = "#document";
    documentElement: ShimHTMLElement;
    head: ShimHTMLElement;
    body: ShimHTMLElement;
    activeElement: any;
    defaultView: any = null;
    hidden = false;
    visibilityState: DocumentVisibilityState = "visible";
    cookie = "";
    readyState: DocumentReadyState = "complete";
    location = locationObj;
    compatMode = "CSS1Compat";

    constructor() {
        super();
        this.ownerDocument = this;
        this.documentElement = new ShimHTMLElement("html");
        this.documentElement.ownerDocument = this;
        this.head = new ShimHTMLElement("head");
        this.head.ownerDocument = this;
        this.body = new ShimHTMLElement("body");
        this.body.ownerDocument = this;
        this.documentElement.appendChild(this.head);
        this.documentElement.appendChild(this.body);
        this.childNodes.push(this.documentElement);
        this.documentElement.parentNode = this;
        this.activeElement = this.body;
    }

    createElement(tag: string): ShimElement {
        const lower = String(tag).toLowerCase();
        const el =
            lower === "canvas" ? new ShimHTMLCanvasElement(lower) : new ShimHTMLElement(lower);
        el.ownerDocument = this;
        return el;
    }

    createElementNS(ns: string, tag: string): ShimElement {
        const el =
            ns === "http://www.w3.org/2000/svg"
                ? new ShimSVGElement(tag)
                : new ShimElement(tag, ns);
        el.ownerDocument = this;
        return el;
    }

    createTextNode(text: string): ShimText {
        const t = new ShimText(text);
        t.ownerDocument = this;
        return t;
    }

    createComment(text: string): ShimComment {
        const c = new ShimComment(text);
        c.ownerDocument = this;
        return c;
    }

    createDocumentFragment(): ShimDocumentFragment {
        const f = new ShimDocumentFragment();
        f.ownerDocument = this;
        return f;
    }

    createEvent(name: string): ShimEvent {
        const lower = String(name).toLowerCase();
        if (lower === "mouseevents" || lower === "mouseevent") return new ShimMouseEvent("");
        if (lower === "uievents" || lower === "uievent") return new ShimUIEvent("");
        return new ShimEvent("");
    }

    createRange(): any {
        return {
            setStart() {},
            setEnd() {},
            commonAncestorContainer: this.body,
            createContextualFragment: (html: string) => {
                const f = this.createDocumentFragment();
                f.appendChild(this.createTextNode(html));
                return f;
            },
        };
    }

    getElementById(id: string): ShimElement | null {
        return queryAllIn(this, `#${id}`)[0] ?? null;
    }

    querySelector(sel: string): ShimElement | null {
        return queryAllIn(this, sel)[0] ?? null;
    }

    querySelectorAll(sel: string): ShimElement[] {
        return queryAllIn(this, sel);
    }

    getElementsByTagName(tag: string): ShimElement[] {
        return queryAllIn(this, tag.toLowerCase() === "*" ? "*" : tag.toLowerCase());
    }

    getElementsByClassName(names: string): ShimElement[] {
        const cls = names
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map((c) => "." + c)
            .join("");
        return cls ? queryAllIn(this, cls) : [];
    }

    hasFocus(): boolean {
        return true;
    }
}

class ShimStorage {
    private data = new Map<string, string>();
    get length(): number {
        return this.data.size;
    }
    getItem(k: string): string | null {
        return this.data.get(String(k)) ?? null;
    }
    setItem(k: string, v: string): void {
        this.data.set(String(k), String(v));
    }
    removeItem(k: string): void {
        this.data.delete(String(k));
    }
    clear(): void {
        this.data.clear();
    }
    key(i: number): string | null {
        return Array.from(this.data.keys())[i] ?? null;
    }
}

const documentObj = new ShimDocument();
const windowObj = globalThis as any;
const windowEvents = new ShimEventTarget();
documentObj.defaultView = windowObj;

// Make window === globalThis so Object.defineProperty(window, "caches"/"parent", ...) stays in sync.
const globalsToInstall: Record<string, any> = {
    window: windowObj,
    self: windowObj,
    parent: windowObj,
    top: windowObj,
    document: documentObj,
    location: locationObj,
    history: historyObj,
    navigator: {
        userAgent: "bun-test",
        platform: "Win32",
        language: "en-US",
        languages: ["en-US"],
        onLine: true,
        hardwareConcurrency: 4,
        maxTouchPoints: 0,
    },
    localStorage: new ShimStorage(),
    sessionStorage: new ShimStorage(),
    screen: { width: 1280, height: 720, availWidth: 1280, availHeight: 720, colorDepth: 24 },
    innerWidth: 1280,
    innerHeight: 720,
    outerWidth: 1280,
    outerHeight: 720,
    devicePixelRatio: 1,
    Event: ShimEvent,
    CustomEvent: ShimCustomEvent,
    UIEvent: ShimUIEvent,
    MouseEvent: ShimMouseEvent,
    WheelEvent: ShimWheelEvent,
    KeyboardEvent: ShimKeyboardEvent,
    TouchEvent: ShimTouchEvent,
    FocusEvent: ShimFocusEvent,
    MessageEvent: ShimMessageEvent,
    EventTarget: ShimEventTarget,
    Node: ShimNode,
    Element: ShimElement,
    HTMLElement: ShimHTMLElement,
    HTMLCanvasElement: ShimHTMLCanvasElement,
    SVGElement: ShimSVGElement,
    Document: ShimDocument,
    DocumentFragment: ShimDocumentFragment,
    Text: ShimText,
    Comment: ShimComment,
    MutationObserver: ShimMutationObserver,
    ResizeObserver: ShimResizeObserver,
    NodeFilter: {
        SHOW_ELEMENT: 1,
        SHOW_TEXT: 4,
        FILTER_ACCEPT: 1,
        FILTER_REJECT: 2,
        FILTER_SKIP: 3,
    },
    _listeners: windowEvents._listeners,
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
    dispatchEvent: (event: any) => {
        if (!event || !event.type) return true;
        event.target = windowObj;
        event.srcElement = windowObj;
        invokeListeners(windowEvents, event.type, event, true);
        if (!event._stoppedImmediate) {
            invokeListeners(windowEvents, event.type, event, false);
        }
        event.currentTarget = null;
        return !event.defaultPrevented;
    },
    getComputedStyle: (el: any) => el?.style ?? createStyleProxy(),
    matchMedia: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => false,
    }),
    requestAnimationFrame: (cb: FrameRequestCallback) =>
        setTimeout(() => cb(performance.now()), 16) as unknown as number,
    cancelAnimationFrame: (id: number) => clearTimeout(id as any),
    postMessage: (data: any, targetOrigin?: string) => {
        queueMicrotask(() => {
            windowObj.dispatchEvent(
                new ShimMessageEvent("message", { data, origin: targetOrigin ?? "*" }),
            );
        });
    },
    getSelection: () => ({
        removeAllRanges() {},
        addRange() {},
        rangeCount: 0,
    }),
    focus: () => {},
    blur: () => {},
    scrollTo: () => {},
    atob: (s: string) => Buffer.from(s, "base64").toString("binary"),
    btoa: (s: string) => Buffer.from(s, "binary").toString("base64"),
    IS_REACT_ACT_ENVIRONMENT: true,
    HTMLIFrameElement: class ShimHTMLIFrameElement extends ShimHTMLElement {},
    HTMLInputElement: class ShimHTMLInputElement extends ShimHTMLElement {},
    HTMLButtonElement: class ShimHTMLButtonElement extends ShimHTMLElement {},
    HTMLAnchorElement: class ShimHTMLAnchorElement extends ShimHTMLElement {},
    HTMLTextAreaElement: class ShimHTMLTextAreaElement extends ShimHTMLElement {},
    HTMLSelectElement: class ShimHTMLSelectElement extends ShimHTMLElement {},
};

for (const [key, val] of Object.entries(globalsToInstall)) {
    if (key === "navigator") {
        try {
            Object.defineProperty(globalThis, key, {
                configurable: true,
                writable: true,
                value: val,
            });
        } catch {
            // Keep Bun's navigator if non-configurable.
        }
        continue;
    }
    if (
        (globalThis as any)[key] === undefined ||
        key === "Event" ||
        key === "CustomEvent" ||
        key === "EventTarget" ||
        key === "MessageEvent" ||
        key === "addEventListener" ||
        key === "removeEventListener" ||
        key === "dispatchEvent"
    ) {
        (globalThis as any)[key] = val;
    }
}

// ---------- Jest compatibility shims for Bun ----------

const jestGlobal = bunJest as any;

function getCallerDir(): string | undefined {
    const stack = new Error().stack;
    if (!stack) return undefined;
    for (const line of stack.split("\n")) {
        if (line.includes("bun-test-setup.ts")) continue;
        // Match Windows or POSIX paths in stack frames (e.g. `at foo (F:\...\file.test.ts:1:2)` or `at F:\...\file.test.ts:1:2`).
        const match = line.match(/\(?([A-Za-z]:[\\/][^():\n]+|\/[^():\n]+):\d+:\d+\)?/);
        if (match && match[1]) {
            return path.dirname(match[1]);
        }
    }
    return undefined;
}

function resolveMockTarget(moduleName: string): string {
    if (!moduleName.startsWith(".") && !moduleName.startsWith("/")) {
        return moduleName;
    }
    const callerDir = getCallerDir();
    if (!callerDir) return moduleName;
    const base = path.resolve(callerDir, moduleName);
    // Preserve `?url` virtual module keys if needed.
    if (moduleName.endsWith("?url")) {
        return base;
    }
    try {
        return Bun.resolveSync(moduleName, callerDir);
    } catch {
        return base;
    }
}

function wrapModuleFactory(factory?: () => any): (() => any) | undefined {
    if (!factory) return undefined;
    return () => {
        const res = factory();
        if (res === null || (typeof res !== "object" && typeof res !== "function")) {
            return { __esModule: true, default: res };
        }
        if (
            typeof res === "object" &&
            !Array.isArray(res) &&
            !(res as any).__esModule &&
            !("default" in res)
        ) {
            return { ...res, default: res };
        }
        return res;
    };
}

const origMock = typeof jestGlobal.mock === "function" ? jestGlobal.mock.bind(jestGlobal) : null;
if (origMock) {
    jestGlobal.mock = (moduleName: string, factory?: () => any, options?: any) => {
        return origMock(resolveMockTarget(moduleName), wrapModuleFactory(factory), options);
    };
}

jestGlobal.mocked = (item: any) => item;

jestGlobal.doMock = (moduleName: string, factory?: () => any, options?: any) => {
    return mock.module(
        resolveMockTarget(moduleName),
        wrapModuleFactory(factory) ?? (() => ({})),
        options,
    );
};

jestGlobal.resetModules = () => {
    const cache = require.cache as Record<string, any>;
    for (const key of Object.keys(cache)) {
        if (!key.includes("node_modules")) {
            delete cache[key];
        }
    }
};

jestGlobal.isolateModules = (fn: () => void) => {
    const cache = require.cache as Record<string, any>;
    const snapshot = new Map<string, any>();
    for (const key of Object.keys(cache)) {
        if (!key.includes("node_modules")) {
            snapshot.set(key, cache[key]);
            delete cache[key];
        }
    }
    try {
        fn();
    } finally {
        for (const key of Object.keys(cache)) {
            if (!key.includes("node_modules")) {
                delete cache[key];
            }
        }
        for (const [key, mod] of snapshot) {
            cache[key] = mod;
        }
    }
};

// Expose patched jest on globalThis too so preloaded code and tests see the same helpers.
if ((globalThis as any).jest === undefined) {
    (globalThis as any).jest = jestGlobal;
}

// Match @testing-library/jest-dom's toBeInTheDocument() without loading its full dependency tree.
expect.extend({
    toBeInTheDocument(received: any) {
        const pass =
            received !== null &&
            received !== undefined &&
            typeof received === "object" &&
            received.ownerDocument != null &&
            typeof received.ownerDocument.contains === "function" &&
            received.ownerDocument.contains(received);
        return {
            pass,
            message: () =>
                pass
                    ? `Expected element not to be in the document`
                    : `Expected element to be in the document, received ${String(received)}`,
        };
    },
});
