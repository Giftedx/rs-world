import { limitConnections } from "./connectPolicy";

// The policies of a page with this address, and with the policy of public/index.html or without it.
function policies(search: string, hasPolicy = true): (string | null)[] {
    window.history.replaceState({}, "", "/" + search);
    document.head.querySelectorAll("meta").forEach((meta) => meta.remove());
    if (hasPolicy) {
        const meta = document.createElement("meta");
        meta.setAttribute("http-equiv", "Content-Security-Policy");
        meta.setAttribute("content", "connect-src * blob:");
        document.head.appendChild(meta);
    }
    limitConnections();
    return [...document.head.querySelectorAll("meta")].map((meta) => meta.getAttribute("content"));
}

test("the page connects only to its own host, the feed and the lists of names", () => {
    const feed = encodeURIComponent("wss://feed.example:8443/worldfeed?token=a");
    const names = encodeURIComponent("https://names.example/api/our-names");
    const search = `?live=${feed}&highlightFrom=${names}&hideNamesFrom=${names}`;
    expect(policies(search)).toEqual([
        "connect-src * blob:",
        "connect-src 'self' blob: wss://feed.example:8443 https://names.example",
    ]);
});

test("a page without a feed connects only to its own host", () => {
    expect(policies("?live=off&hideNamesFrom=api/names")[1]).toBe("connect-src 'self' blob:");
});

test("the default feed is allowed", () => {
    expect(policies("")[1]).toBe("connect-src 'self' blob: ws://localhost:8888");
});

test("a page without a policy gets none", () => {
    expect(policies("?live=off", false)).toEqual([]);
});
