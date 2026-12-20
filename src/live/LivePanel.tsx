import { useEffect, useRef, useState } from "react";

import { MapViewer } from "../mapviewer/MapViewer";
import "./LivePanel.css";

// Players are rendered 50 at a time; scrolling near the end of the list loads the next 50.
const PAGE_SIZE = 50;
const LOAD_MORE_MARGIN = 100;

function useLiveVersion(mapViewer: MapViewer, listShown: boolean): void {
    const [, setVersion] = useState(0);
    useEffect(() => {
        // While visible, re-render at most 4x a second on feed updates. While hidden (e.g. dashboard
        // ?client=1), only re-render when live/follow presence changes so the bridge's Stop button
        // stays in sync without ticking React 4x/s.
        const read = () =>
            listShown
                ? mapViewer.live?.version ?? 0
                : mapViewer.live
                  ? mapViewer.live.followName
                      ? 2
                      : 1
                  : 0;
        setVersion(read());
        const id = setInterval(() => setVersion(read()), 250);
        return () => clearInterval(id);
    }, [mapViewer, listShown]);
}

function formatHost(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return url;
    }
}

export function formatLiveStats(
    players: number,
    npcs: number,
    tickMs: number,
    ticksReceived: number,
): { npcsText: string; tickText: string } {
    return {
        npcsText: npcs > 0 ? `${npcs} NPCs` : "",
        tickText:
            ticksReceived > 0 && Number.isFinite(tickMs) && tickMs > 0
                ? `${Math.round(tickMs)}ms`
                : "",
    };
}

export function formatPlayerFilterCount(shown: number, total: number, query: string): string {
    return query.trim() ? `${shown} / ${total} matching` : "";
}

export function formatFollowedMeta(player?: {
    x: number;
    z: number;
    level: number;
    combatLevel: number;
}): { combatText: string; coordsTitle: string } {
    if (!player) {
        return { combatText: "", coordsTitle: "" };
    }
    const tx = Math.floor(player.x / 128);
    const tz = Math.floor(player.z / 128);
    return {
        combatText: player.combatLevel > 0 ? `cb ${player.combatLevel}` : "",
        coordsTitle: player.level > 0 ? `(${tx}, ${tz}) · L${player.level}` : `(${tx}, ${tz})`,
    };
}

// listShown false: the panel is hidden (an embedding page hides it), so it skips the sorted list of every player online.
// It still renders its buttons: the dashboard's bridge presses "Stop" to free the camera.
export function LivePanel({
    mapViewer,
    listShown = true,
}: {
    mapViewer: MapViewer;
    listShown?: boolean;
}): JSX.Element | null {
    useLiveVersion(mapViewer, listShown);
    const live = mapViewer.live;
    const [search, setSearch] = useState(live?.playerFilter ?? "");
    const [shownCount, setShownCount] = useState(PAGE_SIZE);
    const [collapsed, setCollapsed] = useState(false);
    const listRef = useRef<HTMLDivElement>(null);
    const followedRef = useRef<HTMLDivElement>(null);
    const scrollToFollowed = useRef(false);

    const players = listShown ? live?.listPlayers() ?? [] : [];
    const followed = live?.followName;
    const followedKey = followed?.toLowerCase();
    const followedIndex = players.findIndex((p) => p[1].toLowerCase() === followedKey);

    const loadMoreNearEnd = () => {
        const list = listRef.current;
        if (
            list &&
            shownCount < players.length &&
            list.scrollTop + list.clientHeight >= list.scrollHeight - LOAD_MORE_MARGIN
        ) {
            setShownCount((count) => count + PAGE_SIZE);
        }
    };

    // When the followed player changes (next/previous, or a click elsewhere), load the list down
    // to them and scroll them into view.
    useEffect(() => {
        if (followedIndex !== -1) {
            setShownCount((count) =>
                Math.max(count, (Math.floor(followedIndex / PAGE_SIZE) + 1) * PAGE_SIZE),
            );
            scrollToFollowed.current = true;
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [followed]);

    useEffect(() => {
        if (scrollToFollowed.current && followedRef.current) {
            scrollToFollowed.current = false;
            followedRef.current.scrollIntoView({ block: "nearest" });
        }
        // Also fills a list too short to scroll yet.
        loadMoreNearEnd();
    });

    if (!live) {
        return null;
    }

    const { world, status, error } = live;
    const statusText =
        status === "open" ? "Live" : status === "connecting" ? "Connecting" : "Offline";

    return (
        <div className={"live-panel rs-border rs-background" + (collapsed ? " collapsed" : "")}>
            <div className="live-header" onClick={() => setCollapsed(!collapsed)}>
                <span className={"live-dot " + status} />
                <span className="live-title">{statusText}</span>
                <span className="live-host">{formatHost(live.url)}</span>
                <button
                    className="live-button live-reconnect"
                    onClick={(event) => {
                        event.stopPropagation();
                        live.reconnect();
                    }}
                >
                    Reconnect
                </button>
                <button
                    className="live-button live-add-view"
                    title={
                        mapViewer.canAddPane()
                            ? "Add a view: split the screen and follow another player (click a view to select it)"
                            : "At most 16 views"
                    }
                    disabled={!mapViewer.canAddPane()}
                    onClick={(event) => {
                        event.stopPropagation();
                        mapViewer.addPane();
                    }}
                >
                    + View
                </button>
                <span className="live-toggle">{collapsed ? "+" : "-"}</span>
            </div>

            {!collapsed && (
                <>
                    {status !== "open" && error && <div className="live-error">{error}</div>}

                    <div className="live-stats">
                        {(() => {
                            const stats = formatLiveStats(
                                world.rosterPlayers.length,
                                world.rosterNpcCount,
                                world.tickMs,
                                world.ticksReceived,
                            );
                            return (
                                <>
                                    <span className="live-value">{world.rosterPlayers.length}</span>{" "}
                                    online
                                    {stats.npcsText && (
                                        <>
                                            <span className="live-dim"> · </span>
                                            <span className="live-value">
                                                {world.rosterNpcCount}
                                            </span>{" "}
                                            NPCs
                                        </>
                                    )}
                                    {stats.tickText && (
                                        <span className="live-dim"> · {stats.tickText}</span>
                                    )}
                                </>
                            );
                        })()}
                    </div>

                    {followed && (() => {
                        const followedPlayer = live.getFollowed();
                        const meta = formatFollowedMeta(followedPlayer);
                        return (
                            <div className="live-follow" title={meta.coordsTitle || undefined}>
                                Following <span className="live-name">{followed}</span>
                                {!followedPlayer ? (
                                    <span className="live-dim"> (finding)</span>
                                ) : (
                                    meta.combatText && (
                                        <span className="live-dim">{meta.combatText}</span>
                                    )
                                )}
                                <button className="live-button" onClick={() => live.unfollow(true)}>
                                    Stop
                                </button>
                            </div>
                        );
                    })()}

                    <div className="live-step">
                        <button
                            className="live-button"
                            title="Previous player ([)"
                            disabled={players.length === 0}
                            onClick={() => live.followAdjacent(-1, mapViewer.camera)}
                        >
                            <span className="live-key">[</span> Prev
                        </button>
                        <button
                            className="live-button"
                            title="Next player (])"
                            disabled={players.length === 0}
                            onClick={() => live.followAdjacent(1, mapViewer.camera)}
                        >
                            Next <span className="live-key">]</span>
                        </button>
                    </div>

                    {(() => {
                        const clearFilter = () => {
                            live.playerFilter = "";
                            setSearch("");
                            setShownCount(PAGE_SIZE);
                            if (listRef.current) {
                                listRef.current.scrollTop = 0;
                            }
                        };
                        const filterCount = formatPlayerFilterCount(
                            players.length,
                            world.rosterPlayers.length,
                            search,
                        );
                        return (
                            <>
                                <div className="live-search-row">
                                    <input
                                        className="live-search"
                                        placeholder="Find a player..."
                                        value={search}
                                        onChange={(e) => {
                                            live.playerFilter = e.target.value;
                                            setSearch(e.target.value);
                                            setShownCount(PAGE_SIZE);
                                            if (listRef.current) {
                                                listRef.current.scrollTop = 0;
                                            }
                                        }}
                                        onKeyDown={(e) => {
                                            if (e.key === "Escape" && search.length > 0) {
                                                e.stopPropagation();
                                                clearFilter();
                                            } else if (e.key === "Enter" && players.length > 0) {
                                                live.goToPlayer(players[0][1], mapViewer.camera);
                                            }
                                        }}
                                    />
                                    {search.length > 0 && (
                                        <button
                                            className="live-button live-search-clear"
                                            title="Clear filter (Esc)"
                                            aria-label="Clear player filter"
                                            onClick={clearFilter}
                                        >
                                            ×
                                        </button>
                                    )}
                                </div>
                                {filterCount && (
                                    <div className="live-dim live-filter-count">{filterCount}</div>
                                )}
                            </>
                        );
                    })()}

                    <div className="live-players" ref={listRef} onScroll={loadMoreNearEnd}>
                        {players.slice(0, shownCount).map(([slot, name, x, z, level, combat]) => {
                            const isFollowed = name.toLowerCase() === followedKey;
                            return (
                                <div
                                    key={slot}
                                    ref={isFollowed ? followedRef : undefined}
                                    className={"live-player" + (isFollowed ? " followed" : "")}
                                    title={`${x}, ${z}${level > 0 ? `, level ${level}` : ""}`}
                                    onClick={() => live.goToPlayer(name, mapViewer.camera)}
                                >
                                    <span className="live-name">{name}</span>
                                    <span className="live-dim">cb {combat}</span>
                                </div>
                            );
                        })}
                        {players.length === 0 && (
                            <div className="live-dim live-more">
                                {world.rosterTick === -1 ? "Waiting for roster..." : "No players"}
                            </div>
                        )}
                    </div>
                </>
            )}
        </div>
    );
}
