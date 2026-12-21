import {
    MouseEvent,
    TouchEvent,
    WheelEvent,
    memo,
    useCallback,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { SingleValue } from "react-select";
import { useResizeObserver } from "usehooks-ts";

import { MapFileIndex, getMapSquareId } from "../../../rs/map/MapFileIndex";
import { clamp } from "../../../util/MathUtil";
import { OsrsSelect } from "../select/OsrsSelect";
import "./WorldMap.css";
import locationsImport from "./locations.json";

interface Location {
    name: string;
    coords: number[];
    size?: string;
}

function getTileSize(size?: string) {
    switch (size) {
        case "large":
            return 2;
        case "medium":
            return 3;
        default:
            return 4;
    }
}

interface LocationOption {
    value: string;
    label: string;
}

const locations: Location[] = locationsImport.locations;
const locationsMap: Record<string, Location> = {};
const locationOptions: LocationOption[] = [];

for (const location of locations) {
    const key = `${location.name} ${location.coords.join(",")}`;
    locationsMap[key] = location;
    locationOptions.push({
        value: key,
        label: location.name,
    });
}

interface Position {
    x: number;
    y: number;
}

const TILE_SIZES = [0.25, 0.375, 0.5, 0.75, 1, 2, 3, 4, 5, 6, 8, 10];

const DEFAULT_TILE_SIZE = 3;

const MAX_X = 100 * 64;
const MAX_Y = 200 * 64;

// TODO: Optimize by writing to 1 image

// A dot drawn on the map, e.g. a live player. x/y are tile coords.
export interface WorldMapMarker {
    key: string;
    x: number;
    y: number;
    label: string;
    color: string;
}

export interface WorldMapProps {
    onDoubleClick: (x: number, y: number, level?: number) => void;

    getPosition: () => Position;
    loadMapImageUrl: (mapX: number, mapY: number) => string | undefined;

    getMarkers?: () => WorldMapMarker[];
    onMarkerClick?: (marker: WorldMapMarker) => void;
    mapFileIndex?: MapFileIndex;
}

export function formatWorldMapCoords(x: number, y: number, level?: number): string {
    const tx = Math.floor(x);
    const ty = Math.floor(y);
    return level != null && level > 0 ? `(${tx}, ${ty}) · L${level}` : `(${tx}, ${ty})`;
}

export function buildWorldMapImagesKey(
    tiles: { id: number; url: string; left: number; bottom: number; size: number }[],
): string {
    if (tiles.length === 0) return "";
    let out = "";
    for (let i = 0; i < tiles.length; i++) {
        const t = tiles[i];
        out += `${t.id}\0${t.left}\0${t.bottom}\0${t.size}\0${t.url}\n`;
    }
    return out;
}

export function buildWorldMapMarkersKey(
    markers: {
        key: string;
        left: number;
        bottom: number;
        dotSize: number;
        color: string;
        label: string;
    }[],
): string {
    if (markers.length === 0) return "";
    let out = "";
    for (let i = 0; i < markers.length; i++) {
        const m = markers[i];
        out += `${m.key}\0${m.left}\0${m.bottom}\0${m.dotSize}\0${m.color}\0${m.label}\n`;
    }
    return out;
}

export const WorldMap = memo(function WorldMap(props: WorldMapProps) {
    const { getPosition, loadMapImageUrl, getMarkers, onMarkerClick, mapFileIndex } = props;
    const filteredLocationOptions = useMemo(() => {
        if (!mapFileIndex) return locationOptions;
        return locationOptions.filter((opt) => {
            const loc = locationsMap[opt.value];
            if (!loc || loc.coords.length < 2) return false;
            return mapFileIndex.getTerrainArchiveId(loc.coords[0] >> 6, loc.coords[1] >> 6) !== -1;
        });
    }, [mapFileIndex]);

    const ref = useRef<HTMLDivElement>(null);
    const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
    const measure = useCallback(() => {
        const element = ref.current;
        if (!element) return;
        // Use the same integer pixel grid for tile bounds and pointer coordinates.
        const width = element.offsetWidth;
        const height = element.offsetHeight;
        setSize((prev) =>
            prev.width === width && prev.height === height ? prev : { width, height },
        );
    }, []);
    useResizeObserver({ ref, box: "border-box", onResize: measure });
    useLayoutEffect(() => {
        measure();
        if (typeof ResizeObserver !== "undefined") return;
        window.addEventListener("resize", measure);
        return () => window.removeEventListener("resize", measure);
    }, [measure]);
    const dragRef = useRef<HTMLDivElement>(null);

    const [isDragging, setIsDragging] = useState(false);
    const startPosRef = useRef<Position>({ x: 0, y: 0 });
    const [hoverPos, setHoverPos] = useState<Position | null>(null);

    const [pos, setPos] = useState(getPosition);
    const [selectedLevel, setSelectedLevel] = useState<number | undefined>(undefined);
    const [tileSizeIndex, setTileSizeIndex] = useState(TILE_SIZES.indexOf(DEFAULT_TILE_SIZE));

    const [images, setImages] = useState<JSX.Element[]>([]);
    const [markers, setMarkers] = useState<JSX.Element[]>([]);

    const requestRef = useRef<number | undefined>();
    const lastImagesKeyRef = useRef<string | undefined>(undefined);
    const lastMarkersKeyRef = useRef<string | undefined>(undefined);

    const tileSize = TILE_SIZES[tileSizeIndex];

    const cameraX = pos.x | 0;
    const cameraY = pos.y | 0;

    const halfWidth = (width / 2) | 0;
    const halfHeight = (height / 2) | 0;

    const animate = (time: DOMHighResTimeStamp) => {
        const halfTileSize = tileSize / 2;
        const imageSize = 64 * tileSize;

        const mapX = pos.x >> 6;
        const mapY = pos.y >> 6;

        const x = halfWidth - (cameraX % 64) * tileSize - halfTileSize;
        const y = halfHeight - (cameraY % 64) * tileSize - halfTileSize;

        const renderStartX = -Math.ceil(x / imageSize) - 1;
        const renderStartY = -Math.ceil(y / imageSize) - 1;

        const renderEndX = Math.ceil((width - x) / imageSize) + 1;
        const renderEndY = Math.ceil((height - y) / imageSize) + 1;

        const imageEntries: {
            id: number;
            url: string;
            mapX: number;
            mapY: number;
            left: number;
            bottom: number;
            size: number;
        }[] = [];

        for (let rx = renderStartX; rx < renderEndX; rx++) {
            for (let ry = renderStartY; ry < renderEndY; ry++) {
                const imageMapX = mapX + rx;
                const imageMapY = mapY + ry;
                const mapId = getMapSquareId(imageMapX, imageMapY);
                const mapUrl = loadMapImageUrl(imageMapX, imageMapY);
                if (mapUrl) {
                    imageEntries.push({
                        id: mapId,
                        url: mapUrl,
                        mapX: imageMapX,
                        mapY: imageMapY,
                        left: x + rx * imageSize,
                        bottom: y + ry * imageSize,
                        size: imageSize,
                    });
                }
            }
        }

        const imagesKey = buildWorldMapImagesKey(imageEntries);
        if (imagesKey !== lastImagesKeyRef.current) {
            lastImagesKeyRef.current = imagesKey;
            setImages(
                imageEntries.map((entry) => (
                    <img
                        key={entry.id}
                        className={`worldmap-image ${entry.mapX}_${entry.mapY}`}
                        src={entry.url}
                        style={{
                            left: entry.left,
                            bottom: entry.bottom,
                            width: entry.size,
                            height: entry.size,
                        }}
                    />
                )),
            );
        }

        if (getMarkers) {
            const markerEntries: {
                marker: WorldMapMarker;
                key: string;
                left: number;
                bottom: number;
                dotSize: number;
                color: string;
                label: string;
            }[] = [];
            const dotSize = clamp(tileSize * 2, 7, 11);
            for (const marker of getMarkers()) {
                const left = halfWidth + (marker.x - cameraX) * tileSize;
                const bottom = halfHeight + (marker.y - cameraY) * tileSize;
                if (left < -10 || bottom < -10 || left > width + 10 || bottom > height + 10) {
                    continue;
                }
                markerEntries.push({
                    marker,
                    key: marker.key,
                    left,
                    bottom,
                    dotSize,
                    color: marker.color,
                    label: marker.label,
                });
            }
            const markersKey = buildWorldMapMarkersKey(markerEntries);
            if (markersKey !== lastMarkersKeyRef.current) {
                lastMarkersKeyRef.current = markersKey;
                setMarkers(
                    markerEntries.map((entry) => (
                        <div
                            key={entry.key}
                            className="worldmap-marker"
                            title={entry.label}
                            onClick={() => onMarkerClick?.(entry.marker)}
                            style={{
                                left: entry.left - entry.dotSize / 2,
                                bottom: entry.bottom - entry.dotSize / 2,
                                width: entry.dotSize,
                                height: entry.dotSize,
                                backgroundColor: entry.color,
                            }}
                        />
                    )),
                );
            }
        }

        requestRef.current = requestAnimationFrame(animate);
    };

    useLayoutEffect(() => {
        requestRef.current = requestAnimationFrame(animate);
        return () => cancelAnimationFrame(requestRef.current!);
    }, [width, height, pos, tileSize]);

    const onDoubleClick = (event: MouseEvent) => {
        setIsDragging(false);

        const offsetX = event.nativeEvent.offsetX;
        const offsetY = event.nativeEvent.offsetY;

        const deltaX = (offsetX - halfWidth) / tileSize + 0.5;
        const deltaY = (halfHeight - offsetY) / tileSize + 0.5;

        props.onDoubleClick(cameraX + deltaX, cameraY + deltaY, selectedLevel);
    };

    function startDragging(startX: number, startY: number) {
        setIsDragging(true);
        startPosRef.current.x = startX;
        startPosRef.current.y = startY;
    }

    const onMouseDown = (event: MouseEvent) => {
        const rect = dragRef.current?.getBoundingClientRect();
        const offsetX = rect?.left ?? 0;
        const offsetY = rect?.top ?? 0;

        startDragging(event.clientX - offsetX, event.clientY - offsetY);
    };

    const onTouchStart = (event: TouchEvent) => {
        const touch = event.touches[0];
        const rect = dragRef.current?.getBoundingClientRect();
        const offsetX = rect?.left ?? 0;
        const offsetY = rect?.top ?? 0;
        startDragging(touch.clientX - offsetX, touch.clientY - offsetY);
    };

    const drag = (x: number, y: number) => {
        const startPos = startPosRef.current;
        const deltaX = (startPos.x - x) / tileSize;
        const deltaY = (y - startPos.y) / tileSize;

        startPos.x = x;
        startPos.y = y;
        setPos((pos) => {
            return {
                x: clamp(pos.x + deltaX, 0, MAX_X),
                y: clamp(pos.y + deltaY, 0, MAX_Y),
            };
        });
    };

    const onMouseMove = (event: MouseEvent) => {
        if (isDragging) {
            const rect = dragRef.current?.getBoundingClientRect();
            const offsetX = rect?.left ?? 0;
            const offsetY = rect?.top ?? 0;

            drag(event.clientX - offsetX, event.clientY - offsetY);
        }
        const offsetX = event.nativeEvent.offsetX;
        const offsetY = event.nativeEvent.offsetY;
        const tx = Math.floor(clamp(cameraX + (offsetX - halfWidth) / tileSize + 0.5, 0, MAX_X));
        const ty = Math.floor(clamp(cameraY + (halfHeight - offsetY) / tileSize + 0.5, 0, MAX_Y));
        setHoverPos((prev) => (prev && prev.x === tx && prev.y === ty ? prev : { x: tx, y: ty }));
    };

    const onMouseLeave = (event: MouseEvent) => {
        stopDragging(event);
        setHoverPos(null);
    };

    const onTouchMove = (event: TouchEvent) => {
        if (isDragging) {
            const touch = event.touches[0];
            const rect = dragRef.current?.getBoundingClientRect();
            const offsetX = rect?.left ?? 0;
            const offsetY = rect?.top ?? 0;
            drag(touch.clientX - offsetX, touch.clientY - offsetY);
        }
    };

    const stopDragging = (event: MouseEvent | TouchEvent) => {
        setIsDragging(false);
    };

    const zoom = (delta: number) => {
        const newIndex = clamp(tileSizeIndex + delta, 0, TILE_SIZES.length - 1);
        setTileSizeIndex(newIndex);
        return TILE_SIZES[newIndex];
    };

    const onMouseWheel = (event: WheelEvent) => {
        const offsetX = event.nativeEvent.offsetX;
        const offsetY = event.nativeEvent.offsetY;

        const deltaX = (offsetX - halfWidth) / tileSize;
        const deltaY = (halfHeight - offsetY) / tileSize;

        const newSize = zoom(-Math.sign(event.deltaY));

        const newDeltaX = (offsetX - halfWidth) / newSize;
        const newDeltaY = (halfHeight - offsetY) / newSize;

        setPos((pos) => {
            return {
                x: clamp(pos.x + deltaX - newDeltaX, 0, MAX_X),
                y: clamp(pos.y + deltaY - newDeltaY, 0, MAX_Y),
            };
        });
    };

    const zoomOut = () => {
        zoom(-1);
    };

    const zoomIn = () => {
        zoom(1);
    };

    const onLocationSelected = useCallback((value: SingleValue<LocationOption>) => {
        if (value) {
            const location = locationsMap[value.value];
            setPos({
                x: location.coords[0],
                y: location.coords[1],
            });
            setSelectedLevel(location.coords[2]);
            setTileSizeIndex(TILE_SIZES.indexOf(getTileSize(location.size)));
        }
    }, []);

    const borderWidth = MAX_X * tileSize;
    const borderHeight = MAX_Y * tileSize;

    const borderOffsetX = cameraX * tileSize;
    const borderOffsetY = cameraY * tileSize;

    return (
        <div className="worldmap-container">
            <div className="worldmap" ref={ref}>
                {images}
                {/* <div className=""
                style={{
                    position: "absolute",
                    left: halfWidth - 2,
                    bottom: halfHeight - 2,
                    width: 4,
                    height: 4,
                    backgroundColor: "cyan",
                    // zIndex: 10,
                }}
            ></div> */}
                <div
                    className="worldmap-border"
                    style={{
                        position: "absolute",
                        left: halfWidth - borderOffsetX,
                        bottom: halfHeight - borderOffsetY,
                        width: borderWidth,
                        height: borderHeight,
                    }}
                ></div>
                <div
                    className={`worldmap-drag ${isDragging ? "dragging" : ""}`}
                    onDoubleClick={onDoubleClick}
                    onMouseDown={onMouseDown}
                    onMouseMove={onMouseMove}
                    onMouseUp={stopDragging}
                    onTouchStart={onTouchStart}
                    onTouchMove={onTouchMove}
                    onTouchEnd={stopDragging}
                    onWheel={onMouseWheel}
                    onMouseLeave={onMouseLeave}
                    title="Double click to teleport"
                    ref={dragRef}
                ></div>
                {markers}
            </div>
            <div className="worldmap-footer rs-border rs-background">
                <span
                    className="flex hide-mobile worldmap-coords"
                    title="Cursor tile coordinates (center when outside map)"
                >
                    {formatWorldMapCoords(
                        hoverPos ? hoverPos.x : cameraX,
                        hoverPos ? hoverPos.y : cameraY,
                        selectedLevel,
                    )}
                </span>
                <div className="worldmap-location-select">
                    <OsrsSelect
                        options={filteredLocationOptions}
                        onChange={onLocationSelected}
                    ></OsrsSelect>
                </div>
                <span className="worldmap-zoom-buttons flex align-right">
                    <div className="worldmap-zoom-button worldmap-zoom-out" onClick={zoomOut}></div>
                    <div className="worldmap-zoom-button worldmap-zoom-in" onClick={zoomIn}></div>
                </span>
            </div>
        </div>
    );
});
