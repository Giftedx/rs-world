import { getDefaultFeedUrl } from "./LiveController";

// The address of the page names the feed and the lists of names, so the policy in public/index.html lets the page
// connect to any host. This adds a policy for exactly the hosts of the address: both policies apply. A page without the
// first one (the development server) gets none.
export function limitConnections(): void {
    if (!document.querySelector('meta[http-equiv="Content-Security-Policy"]')) {
        return;
    }
    const params = new URLSearchParams(window.location.search);
    const urls = [
        params.get("live") ?? getDefaultFeedUrl(),
        params.get("hideNamesFrom"),
        params.get("highlightFrom"),
    ];
    const hosts = new Set(["'self'", "blob:"]);
    for (const url of urls) {
        try {
            hosts.add(new URL(url!).origin);
        } catch {
            // No address, "off", or a path on this host.
        }
    }
    const meta = document.createElement("meta");
    meta.setAttribute("http-equiv", "Content-Security-Policy");
    meta.setAttribute("content", "connect-src " + [...hosts].join(" "));
    document.head.appendChild(meta);
}
