import PicoGL, {
    DrawCall,
    App as PicoApp,
    Program,
    Texture,
    UniformBuffer,
    VertexArray,
    VertexBuffer,
} from "picogl";

import { Camera, ProjectionType } from "../mapviewer/Camera";
import { MapManager } from "../mapviewer/MapManager";
import { DrawRange, newDrawRange } from "../mapviewer/webgl/DrawRange";
import { InteractType } from "../mapviewer/webgl/InteractType";
import { WebGLMapSquare } from "../mapviewer/webgl/WebGLMapSquare";
import { RenderDataWorkerPool } from "../mapviewer/worker/RenderDataWorkerPool";
import { RS_TO_RADIANS } from "../rs/MathConstants";
import { LocTypeLoader } from "../rs/config/loctype/LocTypeLoader";
import { ObjStackability } from "../rs/config/objtype/ObjStackability";
import { ObjTypeLoader } from "../rs/config/objtype/ObjTypeLoader";
import { SeqTypeLoader } from "../rs/config/seqtype/SeqTypeLoader";
import { EntityAnimData, EntityModelSpec } from "./EntityModelLoader";
import { FacePainter, PaintGeometry, PaintView } from "./FacePainter";
import {
    FAR_PLAYER_APPEARANCE,
    FAR_PLAYER_MODEL_KEY,
    FarPlayer,
    MAX_GLIDE_TILES,
} from "./FarPlayers";
import { LiveEntity, LiveNpc, LivePlayer } from "./LiveEntity";
import { LiveWorld } from "./LiveWorld";
import { PlayerAppearance } from "./PlayerAppearance";
import { isKnown, reportFault } from "./UnknownContent";
import {
    LOC_LAYER_GROUND,
    ObjTile,
    StaticLoc,
    StaticLocLookup,
    WorldState,
    getDrawnLocId,
    getLocKey,
    hidesStaticLoc,
} from "./WorldState";

const MAX_PENDING_BAKES = 6;
const MAX_INSTANCES = 4096;
const MAX_FAILED_PAGES = 512;
// Baked frames are cheap to rebuild, GPU memory isn't. Over budget, pages not drawn for a couple
// of seconds are evicted (least recently drawn first). Player and npc pages count twice: their
// geometry is also kept in memory for sorting.
const MAX_PAGE_BYTES = 320 * 1024 * 1024;
const PAGE_IDLE_MS = 2000;
const EVICT_INTERVAL_MS = 500;
// How often obj stacks on squares that weren't loaded are looked at again.
const OBJ_GROUND_RETRY_MS = 500;
// Detail by distance from the camera, in tiles (a player is about 15px tall at 48 on a 1000px
// canvas), so a zoomed-out crowd bakes and draws few pages. Past DETAIL_DISTANCE players drop
// their own colours (from 24 while GPU memory is tight). Past POSE_DISTANCE every player is the
// same default body standing or walking, and npcs only idle.
const DETAIL_DISTANCE = 48;
const DETAIL_DISTANCE_LOW_MEMORY = 24;
const POSE_DISTANCE = 96;
// Players and npcs this near (in tiles) are drawn face by face in the client's paint order, nearest
// first up to a budget of faces a frame. The rest use the depth buffer alone, which lets bulky
// armour swallow amulets and the like.
const PAINT_DISTANCE = DETAIL_DISTANCE;
const MAX_PAINTED_FACES = 192 * 1024;
const PAINTED_DEPTH_PASSES = [false, true] as const;

export type PaintBudget = {
    maxDistance: number;
    maxFaces: number;
    append?: boolean;
};
// Bodies whose centre is farther than this outside the view (in tiles) aren't worth sorting.
const PAINT_CULL_RADIUS = 5;
// Far entities step through their walk or idle anim at this many client cycles per frame.
const FAR_FRAME_CYCLES = 4;
const FAR_PLAYER_SPEC: EntityModelSpec = {
    kind: "player",
    appearance: FAR_PLAYER_APPEARANCE,
    leftHand: -1,
    rightHand: -1,
};
// A loc's centre is at most this many tiles from its tile (half the largest loc size, rounded up).
const LOC_RANGE_MARGIN = 16;
const FAR_PLAYER_IDLE_KEY = "p" + FAR_PLAYER_MODEL_KEY + "@" + FAR_PLAYER_APPEARANCE.readyAnim;
const FAR_PLAYER_WALK_KEY = "p" + FAR_PLAYER_MODEL_KEY + "@" + FAR_PLAYER_APPEARANCE.walkAnim;

// One baked (model, seq): every frame of the animation in a single vertex/index buffer.
class EntityAnimPage {
    lastUsedAt: number = 0;

    constructor(
        readonly key: string,
        readonly interleavedBuffer: VertexBuffer,
        readonly indexBuffer: VertexBuffer,
        readonly vertexArray: VertexArray,
        readonly drawCall: DrawCall,
        readonly frames: DrawRange[],
        readonly framesAlpha: DrawRange[] | undefined,
        readonly frameHeights: Int16Array,
        readonly byteSize: number,
        // For drawing in paint order: the geometry to sort, and the vertices with the shared
        // painted index buffer.
        readonly geometry: PaintGeometry | undefined,
        readonly paintedVertexArray: VertexArray | undefined,
        readonly paintedDrawCall: DrawCall | undefined,
    ) {}

    delete(): void {
        this.vertexArray.delete();
        this.paintedVertexArray?.delete();
        this.interleavedBuffer.delete();
        this.indexBuffer.delete();
    }
}

// A ground obj to draw (see addObjDraws): model is the obj type drawn (the count variant), id
// the obj type itself.
type ObjDraw = {
    key: string;
    model: number;
    id: number;
    level: number;
    x: number;
    y: number;
    z: number;
    plane: number;
};

type PageState = EntityAnimPage | "loading" | "failed";

type RenderItem = {
    page: EntityAnimPage;
    frame: number;
    x: number;
    y: number;
    z: number;
    yaw: number;
    plane: number;
    interactId: number;
    interactType: number;
    pitch: number;
    // Distance from the camera in tiles, for players and npcs that can be painted.
    paintDistance?: number;
};

// A roster player drawn this frame outside the streamed area, for the overlay to name.
export type FarPlayerLabel = {
    name: string;
    x: number;
    z: number;
    // Ground height and model height, in fine units (negative is up).
    groundY: number;
    height: number;
};

export type DrawFunction = (drawCall: DrawCall, drawRanges: number[][]) => void;

export class LiveEntityRenderer {
    pages: Map<string, PageState> = new Map();
    pageBytes: number = 0;
    pendingBakes: number = 0;
    private failedKeys: string[] = [];

    items: RenderItem[] = [];
    farLabels: FarPlayerLabel[] = [];
    private farLabelPool: FarPlayerLabel[] = [];
    private farLabelUsed: number = 0;
    // Last pose drawn per entity, held while a new appearance or anim is still baking.
    lastDrawn: WeakMap<LiveEntity, { page: EntityAnimPage; frame: number }> = new WeakMap();
    // Draw order: items grouped by page, plus where each page's run starts in the data texture.
    pageRuns: { page: EntityAnimPage; start: number; count: number }[] = [];
    private runPool: { page: EntityAnimPage; start: number; count: number }[] = [];
    private byPage: Map<EntityAnimPage, RenderItem[]> = new Map();
    private pageListPool: RenderItem[][] = [];
    private rangeScratch: number[][] = [];
    // Items drawn in the client's face order, nearest first; they lead the data texture. Each has
    // an index range in paintedIndices.
    painted: RenderItem[] = [];
    private paintedRanges: DrawRange[] = [];
    private paintedRangePool: DrawRange[] = [];
    private readonly singleRange: [DrawRange] = [newDrawRange(0, 0)];
    private paintedIndices: Int32Array = new Int32Array(0);
    private paintedIndexCount: number = 0;
    private paintedCursor: number = 0;
    private paintedIndexBuffer?: VertexBuffer;
    private facePainter: FacePainter = new FacePainter();
    private paintView: PaintView = {
        dirX: 0,
        dirY: 0,
        dirZ: 0,
        eyeX: 0,
        eyeY: 0,
        eyeZ: 0,
        ortho: false,
    };

    data: Int32Array = new Int32Array(16 * 4);
    dataTexture?: Texture;
    private dataTextureRows: number = 0;
    private deleted: boolean = false;

    showPlayers: boolean = true;
    showNpcs: boolean = true;

    // Zone state (dynamic locs, ground objs, projectiles, map anims).
    worldState?: WorldState;
    locTypeLoader?: LocTypeLoader;
    objTypeLoader?: ObjTypeLoader;
    getStaticLoc?: StaticLocLookup;
    // Reused render items for the zone state, so drawing it allocates nothing per frame.
    private itemPool: RenderItem[] = [];
    private itemPoolUsed: number = 0;
    private staticLoc: StaticLoc = { id: -1, shape: 0, angle: 0, raise: 0 };
    // Ground obj stacks to draw, rebuilt only when what they depend on changes.
    private objDraws: ObjDraw[] = [];
    private objDrawsState?: WorldState;
    private objDrawsVersion: number = -1;
    private objDrawsLocVersion: number = -1;
    private objDrawsSquares: number = -1;
    private objDrawsAt: number = 0;
    private objDrawsMissing: boolean = false;
    private objPageKeys: Map<number, string> = new Map();

    private now: number = 0;
    private lastEvictAt: number = 0;
    private cameraX: number = 0;
    private cameraY: number = 0;
    private cameraZ: number = 0;
    private detailDistance: number = DETAIL_DISTANCE;
    // Entities this frame and their squared distance from the camera, for nearest-first order.
    private order: LiveEntity[] = [];
    private orderDistance: Float64Array = new Float64Array(256);
    private orderIndex: Uint32Array = new Uint32Array(256);
    private readonly compareOrderDistance = (a: number, b: number): number =>
        this.orderDistance[a] - this.orderDistance[b];

    constructor(
        readonly app: PicoApp,
        readonly program: Program,
        readonly sceneUniformBuffer: UniformBuffer,
        readonly workerPool: RenderDataWorkerPool,
        readonly seqTypeLoader: SeqTypeLoader,
        readonly mapManager: MapManager<WebGLMapSquare>,
        // Multi-view draws each pane's world in turn through the one renderer.
        public world: LiveWorld,
    ) {}

    // Ground height at a fine coord in the RS convention (negative is up), or undefined when the
    // map square isn't loaded. Bridges lift entities onto the level above, like the client.
    // The result is one object that the next call overwrites: read it at once.
    getGroundHeight(level: number, fineX: number, fineZ: number): GroundHeight | undefined {
        return getGroundHeight(this.mapManager, level, fineX, fineZ, this.groundOut);
    }
    private readonly groundOut: GroundHeight = { y: 0, plane: 0 };

    beginPaintedFrame(): void {
        this.paintedCursor = 0;
    }

    prepare(
        maxLevel: number,
        camera: Camera,
        renderDistance: number,
        paintBudget?: PaintBudget,
    ): void {
        this.items.length = 0;
        this.itemPoolUsed = 0;
        this.farLabels.length = 0;
        this.farLabelUsed = 0;
        this.now = performance.now();
        this.cameraX = camera.getPosX();
        this.cameraY = camera.getPosY();
        this.cameraZ = camera.getPosZ();
        this.detailDistance =
            this.pageBytes > MAX_PAGE_BYTES * 0.75 ? DETAIL_DISTANCE_LOW_MEMORY : DETAIL_DISTANCE;

        // Nearest first, so they get the bake slots and instances before the crowd behind them.
        const order = this.order;
        order.length = 0;
        if (this.showPlayers) {
            for (const player of this.world.players.values()) {
                if (player.level <= maxLevel) {
                    order.push(player);
                }
            }
        }
        if (this.showNpcs) {
            for (const npc of this.world.npcs.values()) {
                if (npc.level <= maxLevel && npc.visibleType) {
                    order.push(npc);
                }
            }
        }
        const count = order.length;
        if (this.orderIndex.length < count) {
            this.orderDistance = new Float64Array(count * 2);
            this.orderIndex = new Uint32Array(count * 2);
        }
        const distance = this.orderDistance;
        for (let i = 0; i < count; i++) {
            const dx = order[i].x / 128 - this.cameraX;
            const dz = order[i].z / 128 - this.cameraZ;
            distance[i] = dx * dx + dz * dz;
            this.orderIndex[i] = i;
        }
        const index = this.orderIndex.subarray(0, count).sort(this.compareOrderDistance);
        for (let i = 0; i < count; i++) {
            try {
                this.addEntity(order[index[i]], maxLevel);
            } catch (e) {
                reportFault("drawing an entity", e);
            }
        }
        order.length = 0;

        if (this.showPlayers) {
            this.addFarPlayers(maxLevel, renderDistance);
        }

        if (this.worldState) {
            try {
                this.addWorldState(this.worldState, maxLevel, renderDistance);
            } catch (e) {
                reportFault("drawing the zones", e);
            }
        }

        this.paintItems(camera, paintBudget);
        this.buildRuns();
        this.uploadData();
        this.evictPages();
    }

    private addEntity(e: LiveEntity, maxLevel: number): void {
        if (e.level > maxLevel || this.items.length >= MAX_INSTANCES) {
            return;
        }
        const ground = this.getGroundHeight(e.level, e.x, e.z);
        if (!ground) {
            return;
        }
        const distance = Math.hypot(
            e.x / 128 - this.cameraX,
            ground.y / 128 - this.cameraY,
            e.z / 128 - this.cameraZ,
        );

        const isPlayer = e instanceof LivePlayer;
        const interactType = isPlayer ? InteractType.LIVE_PLAYER : InteractType.LIVE_NPC;

        let page: EntityAnimPage | undefined;
        let frame: number;
        if (distance >= POSE_DISTANCE) {
            // Far away: players share the default body standing or walking (like players outside
            // the streamed area) and npcs only idle, so a crowd draws from a few pages.
            if (isPlayer) {
                page = this.getFarPlayerPage(
                    e.secondaryAnim !== e.readyanim && e.secondaryAnim !== e.turnanim,
                );
            } else {
                const npcType = (e as LiveNpc).visibleType!.id;
                const key = this.getNpcPageKey(npcType, e.readyanim);
                page =
                    this.pageOf(key) ??
                    this.requestPage(key, { kind: "npc", npcType }, e.readyanim);
            }
            frame = page
                ? (Math.floor(this.world.loopCycle / FAR_FRAME_CYCLES) + e.id) % page.frames.length
                : 0;
        } else {
            // The client shows the primary anim over movement (we skip walkmerge blending).
            let seqId = e.secondaryAnim;
            frame = e.secondaryAnimFrame;
            if (e.primaryAnim !== -1 && e.primaryAnimDelay === 0) {
                seqId = e.primaryAnim;
                frame = e.primaryAnimFrame;
            }
            const key = this.getPageKey(e, seqId, distance);
            if (key === undefined) {
                return;
            }
            page =
                this.pageOf(key) ??
                this.requestPage(key, this.getModelSpec(e, seqId, distance), seqId);
            if (!page && e.readyanim !== -1 && seqId !== e.readyanim) {
                // Still baking: hold the idle pose instead of popping out.
                const idle = this.getPageKey(e, e.readyanim, distance);
                page =
                    idle === undefined
                        ? undefined
                        : (this.pageOf(idle) ??
                          this.requestPage(
                              idle,
                              this.getModelSpec(e, e.readyanim, distance),
                              e.readyanim,
                          ));
                frame = 0;
            }
        }
        if (!page) {
            // New body (e.g. just equipped something) not baked yet: keep the last pose.
            const last = this.lastDrawn.get(e);
            if (last && this.pages.get(last.page.key) === last.page) {
                page = last.page;
                frame = last.frame;
            }
        }
        if (page) {
            frame = Math.min(Math.max(frame, 0), page.frames.length - 1);
            const prev = this.lastDrawn.get(e);
            if (!prev) {
                this.lastDrawn.set(e, { page, frame });
            } else {
                prev.page = page;
                prev.frame = frame;
            }
            e.height = page.frameHeights[frame] || e.height;
            this.pushItem(
                page,
                frame,
                e.x,
                ground.y,
                e.z,
                e.yaw,
                0,
                ground.plane,
                e.id,
                interactType,
                distance,
            );
        }

        if (e.spotanimId !== -1 && e.spotanimFrame >= 0) {
            const page = this.getSpotPage(e.spotanimId);
            if (page) {
                this.pushItem(
                    page,
                    e.spotanimFrame,
                    e.x,
                    ground.y - e.spotanimHeight,
                    e.z,
                    e.yaw,
                    0,
                    ground.plane,
                    e.id,
                    interactType,
                );
            }
        }
    }

    private pushItem(
        page: EntityAnimPage,
        frame: number,
        x: number,
        y: number,
        z: number,
        yaw: number,
        pitch: number,
        plane: number,
        interactId: number,
        interactType: number,
        paintDistance?: number,
    ): void {
        if (this.items.length >= MAX_INSTANCES) {
            return;
        }
        let item = this.itemPool[this.itemPoolUsed];
        if (!item) {
            item = {
                page,
                frame,
                x,
                y,
                z,
                yaw,
                plane,
                interactId,
                interactType,
                pitch,
                paintDistance,
            };
            this.itemPool.push(item);
        }
        this.itemPoolUsed++;
        page.lastUsedAt = this.now;
        item.page = page;
        item.frame = Math.min(Math.max(frame, 0), page.frames.length - 1);
        item.x = x;
        item.y = y;
        item.z = z;
        item.yaw = yaw;
        item.pitch = pitch;
        item.plane = plane;
        item.interactId = interactId;
        item.interactType = interactType;
        item.paintDistance = paintDistance;
        this.items.push(item);
    }

    private isOutOfRange(fineX: number, fineZ: number, renderDistance: number): boolean {
        return (
            Math.abs(fineX / 128 - this.cameraX) > renderDistance ||
            Math.abs(fineZ / 128 - this.cameraZ) > renderDistance
        );
    }

    // What a logged-in player sees of the zones besides players and npcs: changed and added
    // locs, ground obj stacks, map anims and projectiles, each on the view's floors only.
    private addWorldState(state: WorldState, maxLevel: number, renderDistance: number): void {
        // The zone state holds the locs of every view's area: in a wall most are out of this view's range. A tile check
        // comes first, with room for the centre of the largest loc; the exact check follows below.
        const locRange = renderDistance + LOC_RANGE_MARGIN;
        for (const loc of state.locs.values()) {
            if (loc.level > maxLevel || this.items.length >= MAX_INSTANCES) {
                continue;
            }
            if (this.isOutOfRange((loc.x << 7) + 64, (loc.z << 7) + 64, locRange)) {
                continue;
            }
            const found = this.getStaticLoc?.(loc.x, loc.z, loc.level, loc.layer, this.staticLoc);
            const staticLoc = found ? this.staticLoc : undefined;
            const id = getDrawnLocId(loc, staticLoc);
            if (id === -1) {
                continue;
            }
            const locType = this.locTypeLoader?.load(id);
            if (!locType) {
                continue;
            }
            const rotated = loc.angle === 1 || loc.angle === 3;
            const sizeX = rotated ? locType.sizeY : locType.sizeX;
            const sizeZ = rotated ? locType.sizeX : locType.sizeY;
            const fineX = (loc.x << 7) + (sizeX << 6);
            const fineZ = (loc.z << 7) + (sizeZ << 6);
            if (this.isOutOfRange(fineX, fineZ, renderDistance)) {
                continue;
            }
            const ground = this.getGroundHeight(loc.level, fineX, fineZ);
            if (!ground) {
                continue;
            }
            const seqId = loc.seq ? loc.seq.id : -1;
            let frame = loc.seq ? loc.animFrame : 0;
            let page = this.requestLocPage(id, loc.shape, loc.angle, seqId);
            if (!page && seqId !== -1) {
                // Anim still baking: show the loc unanimated meanwhile.
                page = this.requestLocPage(id, loc.shape, loc.angle, -1);
                frame = 0;
            }
            if (page) {
                const { y, plane } = ground;
                this.pushItem(page, frame, fineX, y, fineZ, 0, 0, plane, id, InteractType.LOC);
            }
        }

        // Nothing to do against a server that sends no ground objs.
        if (state.objTiles.size > 0 || this.objDraws.length > 0) {
            this.addObjDraws(state, maxLevel, renderDistance);
        }

        for (const anim of state.mapAnims) {
            if (!anim.placed || anim.level > maxLevel || state.loopCycle < anim.startCycle) {
                continue;
            }
            if (this.isOutOfRange(anim.x, anim.z, renderDistance)) {
                continue;
            }
            const page = this.getSpotPage(anim.spotAnim);
            const ground = page && this.getGroundHeight(anim.level, anim.x, anim.z);
            if (page && ground) {
                const { x, y, z } = anim;
                const frame = anim.animFrame;
                this.pushItem(page, frame, x, y, z, 0, 0, ground.plane, 0, InteractType.NONE);
            }
        }

        for (const proj of state.projectiles) {
            if (!proj.placed || !proj.mobile || proj.level > maxLevel) {
                continue;
            }
            const x = proj.x | 0;
            const z = proj.z | 0;
            if (this.isOutOfRange(x, z, renderDistance)) {
                continue;
            }
            const page = this.getSpotPage(proj.spotAnim);
            if (page) {
                const y = proj.y | 0;
                const { yaw, pitch, level } = proj;
                const frame = proj.animFrame;
                this.pushItem(page, frame, x, y, z, yaw, pitch, level, 0, InteractType.NONE);
            }
        }
    }

    // Objs on a table: the client raises the stack by the height of a ground loc that supports
    // items (the static loc on the tile's origin, unless the zone state removed or replaced it).
    private getObjRaise(state: WorldState, tile: ObjTile): number {
        const out = this.staticLoc;
        const found = this.getStaticLoc?.(tile.x, tile.z, tile.level, LOC_LAYER_GROUND, out);
        if (!found || out.raise === 0) {
            return 0;
        }
        const override = state.locs.get(getLocKey(tile.x, tile.z, tile.level, LOC_LAYER_GROUND));
        if (override && hidesStaticLoc(override, out)) {
            return 0;
        }
        return out.raise;
    }

    // Ground obj stacks: which objs show, their models and heights change only with the objs, the
    // locs or the loaded squares, so they are worked out then; each frame just draws the list.
    private addObjDraws(state: WorldState, maxLevel: number, renderDistance: number): void {
        const squares = this.mapManager.mapSquares.size;
        if (
            state !== this.objDrawsState ||
            state.objVersion !== this.objDrawsVersion ||
            state.locVersion !== this.objDrawsLocVersion ||
            squares !== this.objDrawsSquares ||
            (this.objDrawsMissing && this.now - this.objDrawsAt > OBJ_GROUND_RETRY_MS)
        ) {
            this.objDrawsState = state;
            this.objDrawsVersion = state.objVersion;
            this.objDrawsLocVersion = state.locVersion;
            this.objDrawsSquares = squares;
            this.objDrawsAt = this.now;
            this.objDrawsMissing = false;
            this.objDraws.length = 0;
            for (const tile of state.objTiles.values()) {
                const fineX = (tile.x << 7) + 64;
                const fineZ = (tile.z << 7) + 64;
                const ground = this.getGroundHeight(tile.level, fineX, fineZ);
                if (ground) {
                    const y = ground.y - this.getObjRaise(state, tile);
                    this.addObjStack(tile, fineX, y, fineZ, ground.plane);
                } else {
                    // Its square isn't loaded yet.
                    this.objDrawsMissing = true;
                }
            }
        }
        for (const draw of this.objDraws) {
            if (draw.level > maxLevel || this.items.length >= MAX_INSTANCES) {
                continue;
            }
            if (this.isOutOfRange(draw.x, draw.z, renderDistance)) {
                continue;
            }
            const page =
                this.pageOf(draw.key) ??
                this.requestPage(draw.key, { kind: "obj", obj: draw.model }, -1);
            if (page) {
                const { x, y, z } = draw;
                this.pushItem(page, 0, x, y, z, 0, 0, draw.plane, draw.id, InteractType.OBJ);
            }
        }
    }

    // Port of Client.showObject: the most valuable obj on top, then up to two of other types.
    private addObjStack(tile: ObjTile, x: number, y: number, z: number, plane: number): void {
        const objTypeLoader = this.objTypeLoader;
        if (!objTypeLoader) {
            return;
        }
        const objs = tile.objs;
        let top = -1;
        let topCost = -99999999;
        for (let i = 0; i < objs.length; i++) {
            if (!isKnown("obj", objTypeLoader, objs[i].id)) {
                continue;
            }
            const type = objTypeLoader.load(objs[i].id);
            let cost = type.price;
            if (type.stackability === ObjStackability.ALWAYS) {
                cost *= objs[i].count + 1;
            }
            if (cost > topCost) {
                topCost = cost;
                top = i;
            }
        }
        if (top === -1) {
            return;
        }
        const topId = objs[top].id;
        let bottom = -1;
        let middle = -1;
        for (let i = 0; i < objs.length; i++) {
            const id = objs[i].id;
            if (id === topId || !isKnown("obj", objTypeLoader, id)) {
                continue;
            }
            if (bottom === -1) {
                bottom = i;
            } else if (middle === -1 && id !== objs[bottom].id) {
                middle = i;
            }
        }
        const level = tile.level;
        this.addObjDraw(objTypeLoader, objs[top].id, objs[top].count, level, x, y, z, plane);
        if (middle !== -1) {
            const obj = objs[middle];
            this.addObjDraw(objTypeLoader, obj.id, obj.count, level, x, y, z, plane);
        }
        if (bottom !== -1) {
            const obj = objs[bottom];
            this.addObjDraw(objTypeLoader, obj.id, obj.count, level, x, y, z, plane);
        }
    }

    private addObjDraw(
        objTypeLoader: ObjTypeLoader,
        id: number,
        count: number,
        level: number,
        x: number,
        y: number,
        z: number,
        plane: number,
    ): void {
        // The type's count variant (coins pile up, arrows bundle) like ObjType.getModelLit.
        const model = objTypeLoader.load(id).getCountObj(objTypeLoader, count).id;
        let key = this.objPageKeys.get(model);
        if (key === undefined) {
            key = "o" + model;
            this.objPageKeys.set(model, key);
        }
        this.objDraws.push({ key, model, id, level, x, y, z, plane });
    }

    // Page keys are built only when the page isn't cached yet, to keep the per-frame path lean.
    private locPageKeys: Map<number, string> = new Map();

    private requestLocPage(
        id: number,
        shape: number,
        angle: number,
        seqId: number,
    ): EntityAnimPage | undefined {
        // (id, shape, angle, seq) packed: id < 2^16, shape < 32, angle < 4, seq + 1 < 2^16.
        const packed = (((seqId + 1) * 32 + shape) * 4 + angle) * 65536 + id;
        let key = this.locPageKeys.get(packed);
        if (key === undefined) {
            key = "l" + id + ":" + shape + ":" + angle + "@" + seqId;
            this.locPageKeys.set(packed, key);
        }
        const state = this.pages.get(key);
        if (state instanceof EntityAnimPage) {
            return state;
        }
        return this.requestPage(key, { kind: "loc", loc: id, shape, angle }, seqId);
    }

    private spotPageKeys: Map<number, string> = new Map();

    private getSpotPage(spotAnim: number): EntityAnimPage | undefined {
        let key = this.spotPageKeys.get(spotAnim);
        if (key !== undefined) {
            const state = this.pages.get(key);
            if (state instanceof EntityAnimPage) {
                return state;
            }
        }
        const spot = this.world.spotAnimTypeLoader?.load(spotAnim);
        if (!spot) {
            return undefined;
        }
        if (key === undefined) {
            key = "s" + spotAnim + "@" + spot.sequenceId;
            this.spotPageKeys.set(spotAnim, key);
        }
        const state = this.pages.get(key);
        if (state instanceof EntityAnimPage) {
            return state;
        }
        return this.requestPage(key, { kind: "spot", spotAnim }, spot.sequenceId);
    }

    // Online players outside the streamed area, from the roster: all share one default body
    // that stands or walks, gliding between roster updates.
    private addFarPlayers(maxLevel: number, renderDistance: number): void {
        const far = this.world.far;
        if (far.players.size === 0) {
            return;
        }
        const idle = this.getFarPlayerPage(false);
        if (!idle) {
            return;
        }
        const walk = this.getFarPlayerPage(true) ?? idle;
        const loopCycle = this.world.loopCycle;
        const t = far.getProgress(loopCycle);
        // Only the squares that can hold a player in range: a far player is drawn within MAX_GLIDE_TILES of their
        // roster tile.
        const reach = renderDistance + MAX_GLIDE_TILES;
        const sx0 = Math.max(0, Math.floor((this.cameraX - reach) / 64));
        const sx1 = Math.floor((this.cameraX + reach) / 64);
        const sz0 = Math.max(0, Math.floor((this.cameraZ - reach) / 64));
        const sz1 = Math.min(255, Math.floor((this.cameraZ + reach) / 64));
        for (let sx = sx0; sx <= sx1; sx++) {
            for (let sz = sz0; sz <= sz1; sz++) {
                const list = far.squares.get(sx * 256 + sz);
                if (list) {
                    this.addFarSquare(list, maxLevel, renderDistance, t, loopCycle, idle, walk);
                }
            }
        }
    }

    private addFarSquare(
        list: FarPlayer[],
        maxLevel: number,
        renderDistance: number,
        t: number,
        loopCycle: number,
        idle: EntityAnimPage,
        walk: EntityAnimPage,
    ): void {
        const far = this.world.far;
        for (let i = 0; i < list.length; i++) {
            const p = list[i];
            if (this.items.length >= MAX_INSTANCES) {
                return;
            }
            if (p.level > maxLevel) {
                continue;
            }
            const x = Math.round(p.fromX + (p.toX - p.fromX) * t);
            const z = Math.round(p.fromZ + (p.toZ - p.fromZ) * t);
            if (
                Math.abs(x / 128 - this.cameraX) > renderDistance ||
                Math.abs(z / 128 - this.cameraZ) > renderDistance ||
                this.world.players.has(p.slot)
            ) {
                continue;
            }
            const ground = this.getGroundHeight(p.level, x, z);
            if (!ground) {
                continue;
            }
            const page = far.isMoving(p, t) ? walk : idle;
            const frame = (Math.floor(loopCycle / FAR_FRAME_CYCLES) + p.slot) % page.frames.length;
            this.pushItem(
                page,
                frame,
                x,
                ground.y,
                z,
                p.yaw,
                0,
                ground.plane,
                p.slot,
                InteractType.LIVE_PLAYER,
            );
            let label = this.farLabelPool[this.farLabelUsed];
            if (!label) {
                label = { name: p.name, x, z, groundY: ground.y, height: page.frameHeights[frame] };
                this.farLabelPool.push(label);
            } else {
                label.name = p.name;
                label.x = x;
                label.z = z;
                label.groundY = ground.y;
                label.height = page.frameHeights[frame];
            }
            this.farLabelUsed++;
            this.farLabels.push(label);
        }
    }

    // The default body every far player shares, walking or standing (standing while the walk
    // is still baking).
    private getFarPlayerPage(walking: boolean): EntityAnimPage | undefined {
        const seqId = walking ? FAR_PLAYER_APPEARANCE.walkAnim : FAR_PLAYER_APPEARANCE.readyAnim;
        const key = walking ? FAR_PLAYER_WALK_KEY : FAR_PLAYER_IDLE_KEY;
        const page = this.pageOf(key) ?? this.requestPage(key, FAR_PLAYER_SPEC, seqId, true);
        return page ?? (walking ? this.getFarPlayerPage(false) : undefined);
    }

    private pageOf(key: string): EntityAnimPage | undefined {
        const state = this.pages.get(key);
        return state instanceof EntityAnimPage ? state : undefined;
    }

    // Page keys are strings: each one is built once and kept, so a frame builds none.
    private npcPageKeys: Map<number, string> = new Map();

    private getNpcPageKey(npcType: number, seqId: number): string {
        // npcType < 2^16, seqId + 1 < 2^16.
        const packed = npcType * 65536 + (seqId + 1);
        let key = this.npcPageKeys.get(packed);
        if (key === undefined) {
            key = "n" + npcType + "@" + seqId;
            this.npcPageKeys.set(packed, key);
        }
        return key;
    }

    // The held-item swap a seq makes on a player's body (-1 for none).
    private getHands(e: LiveEntity, seqId: number, out: [number, number]): [number, number] {
        out[0] = -1;
        out[1] = -1;
        if (seqId !== -1 && seqId === e.primaryAnim) {
            const seq = this.seqTypeLoader.load(seqId);
            out[0] = seq.leftHandItem;
            out[1] = seq.rightHandItem;
        }
        return out;
    }
    private hands: [number, number] = [-1, -1];

    // Which body to draw, as its page key: npc type, or player appearance plus any held-item swap the seq makes. The
    // entity keeps its last key with what it was built from, so a frame builds a string only when one of them changes.
    private getPageKey(e: LiveEntity, seqId: number, distance: number): string | undefined {
        let model: string | number;
        let left = -1;
        let right = -1;
        if (e instanceof LiveNpc) {
            model = e.visibleType!.id;
        } else {
            const player = e as LivePlayer;
            if (!player.appearance) {
                return undefined;
            }
            const hands = this.getHands(e, seqId, this.hands);
            left = hands[0];
            right = hands[1];
            model = distance > this.detailDistance ? player.lodModelKey : player.modelKey;
        }
        const cached = e.pageKey;
        if (
            cached.model === model &&
            cached.seq === seqId &&
            cached.left === left &&
            cached.right === right
        ) {
            return cached.key;
        }
        const key =
            typeof model === "number"
                ? "n" + model + "@" + seqId
                : "p" + model + (left >= 0 || right >= 0 ? `|${left}|${right}` : "") + "@" + seqId;
        cached.model = model;
        cached.seq = seqId;
        cached.left = left;
        cached.right = right;
        cached.key = key;
        return key;
    }

    // What the worker bakes for a page key from getPageKey (built only for a page that is not baked yet).
    private getModelSpec(e: LiveEntity, seqId: number, distance: number): EntityModelSpec {
        if (e instanceof LiveNpc) {
            return { kind: "npc", npcType: e.visibleType!.id };
        }
        const player = e as LivePlayer;
        const [leftHand, rightHand] = this.getHands(e, seqId, [-1, -1]);
        const appearance =
            distance > this.detailDistance ? player.lodAppearance! : player.appearance!;
        this.logUnknownParts(appearance);
        return { kind: "player", appearance, leftHand, rightHand };
    }

    // The worker leaves out a worn obj that the cache does not hold, and bakes no body for such an npc type.
    private logUnknownParts(appearance: PlayerAppearance): void {
        if (appearance.transmog !== -1) {
            isKnown("npc", this.world.npcTypeLoader, appearance.transmog);
            return;
        }
        const loader = this.objTypeLoader;
        for (const part of appearance.parts) {
            if (loader && part >= 0x200) {
                isKnown("obj", loader, part - 0x200);
            }
        }
    }

    private requestPage(
        key: string,
        spec: EntityModelSpec,
        seqId: number,
        skipPaint: boolean = false,
    ): EntityAnimPage | undefined {
        const state = this.pages.get(key);
        if (state instanceof EntityAnimPage) {
            return state;
        }
        if (state || this.pendingBakes >= MAX_PENDING_BAKES) {
            return undefined;
        }

        this.pages.set(key, "loading");
        this.pendingBakes++;
        this.workerPool
            .queueEntityAnim(
                skipPaint ? { key, spec, seqId, skipPaint: true } : { key, spec, seqId },
            )
            .then((data) => {
                if (this.deleted || this.pages.get(key) !== "loading") {
                    return;
                }
                if (!data || data.indices.length === 0) {
                    this.markFailed(key);
                    return;
                }
                this.pages.set(key, this.createPage(data));
            })
            .catch((e) => {
                if (this.deleted) {
                    return;
                }
                console.error("Failed baking live entity", key, e);
                this.markFailed(key);
            })
            .finally(() => {
                this.pendingBakes--;
            });
        return undefined;
    }

    private markFailed(key: string): void {
        this.pages.set(key, "failed");
        this.failedKeys.push(key);
        if (this.failedKeys.length > MAX_FAILED_PAGES) {
            const drop = this.failedKeys.length - MAX_FAILED_PAGES;
            for (let i = 0; i < drop; i++) {
                const oldKey = this.failedKeys[i];
                if (this.pages.get(oldKey) === "failed") {
                    this.pages.delete(oldKey);
                }
            }
            this.failedKeys.splice(0, drop);
        }
    }

    private createPage(data: EntityAnimData): EntityAnimPage {
        const interleavedBuffer = this.app.createInterleavedBuffer(12, data.vertices);
        const indexBuffer = this.app.createIndexBuffer(PicoGL.UNSIGNED_INT, data.indices);
        const createVertexArray = (indices: VertexBuffer) =>
            this.app
                .createVertexArray()
                .vertexAttributeBuffer(0, interleavedBuffer, {
                    type: PicoGL.UNSIGNED_INT,
                    size: 3,
                    stride: 12,
                    integer: true as any,
                })
                .indexBuffer(indices);
        const createDrawCall = (vertexArray: VertexArray) =>
            this.app
                .createDrawCall(this.program, vertexArray)
                .uniformBlock("SceneUniforms", this.sceneUniformBuffer);
        const vertexArray = createVertexArray(indexBuffer);
        const drawCall = createDrawCall(vertexArray);
        let byteSize = data.vertices.byteLength + data.indices.byteLength;

        let geometry: PaintGeometry | undefined;
        let paintedVertexArray: VertexArray | undefined;
        let paintedDrawCall: DrawCall | undefined;
        if (data.facePriorities) {
            const { buffer, byteOffset, byteLength } = data.vertices;
            geometry = {
                vertices: new Uint32Array(buffer, byteOffset, byteLength / 4),
                indices: data.indices,
                priorities: data.facePriorities,
            };
            paintedVertexArray = createVertexArray(this.getPaintedIndexBuffer());
            paintedDrawCall = createDrawCall(paintedVertexArray);
            // Held twice: on the GPU and here.
            byteSize = byteSize * 2 + data.facePriorities.byteLength;
        }
        this.pageBytes += byteSize;
        return new EntityAnimPage(
            data.key,
            interleavedBuffer,
            indexBuffer,
            vertexArray,
            drawCall,
            data.frames,
            data.framesAlpha,
            data.frameHeights,
            byteSize,
            geometry,
            paintedVertexArray,
            paintedDrawCall,
        );
    }

    private getPaintedIndexBuffer(): VertexBuffer {
        if (!this.paintedIndexBuffer) {
            this.paintedIndices = new Int32Array(MAX_PAINTED_FACES * 3);
            this.paintedIndexBuffer = this.app.createIndexBuffer(
                PicoGL.UNSIGNED_INT,
                3,
                this.paintedIndices,
                PicoGL.DYNAMIC_DRAW,
            );
        }
        return this.paintedIndexBuffer;
    }

    // Moves the nearest bodies from items to painted, with their faces sorted for this view.
    private paintItems(camera: Camera, budget?: PaintBudget): void {
        const { items, painted } = this;
        painted.length = 0;
        this.paintedRanges.length = 0;
        const maxDistance = budget?.maxDistance ?? PAINT_DISTANCE;
        const maxIndices = budget
            ? Math.min(budget.maxFaces * 3, this.paintedIndices.length)
            : this.paintedIndices.length;
        const base =
            budget?.append &&
            this.paintedCursor > 0 &&
            this.paintedCursor + maxIndices <= this.paintedIndices.length
                ? this.paintedCursor
                : 0;
        const limit = Math.min(base + maxIndices, this.paintedIndices.length);
        this.paintedIndexCount = base;

        // The camera looks along -z in view space, whose z axis is the view matrix's third row.
        const m = camera.viewMatrix;
        const dirX = -m[2];
        const dirY = -m[6];
        const dirZ = -m[10];
        const view = this.paintView;
        view.dirY = dirY;
        view.ortho = camera.projectionType === ProjectionType.ORTHO;

        let kept = 0;
        for (const item of items) {
            const { geometry, frames, framesAlpha } = item.page;
            const opaque = frames[item.frame];
            const alpha = framesAlpha?.[item.frame];
            const elements = opaque[1] + (alpha ? alpha[1] : 0);
            if (
                !geometry ||
                item.paintDistance === undefined ||
                item.paintDistance > maxDistance ||
                elements === 0 ||
                this.paintedIndexCount + elements > limit ||
                !camera.frustum.intersectsSphere(
                    item.x / 128,
                    item.y / 128,
                    item.z / 128,
                    PAINT_CULL_RADIUS,
                )
            ) {
                items[kept++] = item;
                continue;
            }

            // Into the model's space: undo the shader's yaw.
            const yaw = item.yaw * RS_TO_RADIANS;
            const sin = Math.sin(yaw);
            const cos = Math.cos(yaw);
            const eyeX = this.cameraX * 128 - item.x;
            const eyeZ = this.cameraZ * 128 - item.z;
            view.dirX = dirX * cos - dirZ * sin;
            view.dirZ = dirX * sin + dirZ * cos;
            view.eyeX = eyeX * cos - eyeZ * sin;
            view.eyeY = this.cameraY * 128 - item.y;
            view.eyeZ = eyeX * sin + eyeZ * cos;

            // The frame's opaque and transparent faces are baked one after the other.
            const start = this.paintedIndexCount;
            this.paintedIndexCount = this.facePainter.paint(
                geometry,
                opaque[0] / 4,
                elements,
                view,
                this.paintedIndices,
                start,
            );
            const rangeIndex = painted.length;
            let range = this.paintedRangePool[rangeIndex];
            if (!range) {
                range = newDrawRange(start * 4, this.paintedIndexCount - start);
                this.paintedRangePool.push(range);
            } else {
                range[0] = start * 4;
                range[1] = this.paintedIndexCount - start;
            }
            painted.push(item);
            this.paintedRanges.push(range);
        }
        items.length = kept;

        const written = this.paintedIndexCount - base;
        if (written > 0) {
            this.getPaintedIndexBuffer().data(
                this.paintedIndices.subarray(base, this.paintedIndexCount),
                base * 4,
            );
            this.paintedCursor = this.paintedIndexCount;
        }
    }

    private buildRuns(): void {
        const byPage = this.byPage;
        for (const list of byPage.values()) {
            list.length = 0;
            this.pageListPool.push(list);
        }
        byPage.clear();

        for (let i = 0; i < this.items.length; i++) {
            const item = this.items[i];
            let list = byPage.get(item.page);
            if (!list) {
                list = this.pageListPool.pop() ?? [];
                byPage.set(item.page, list);
            }
            list.push(item);
        }

        this.pageRuns.length = 0;
        this.items.length = 0;
        let runIdx = 0;
        for (const [page, list] of byPage) {
            let run = this.runPool[runIdx];
            if (!run) {
                run = { page, start: 0, count: 0 };
                this.runPool.push(run);
            }
            run.page = page;
            // Painted items lead the data texture.
            run.start = this.painted.length + this.items.length;
            run.count = list.length;
            runIdx++;
            this.pageRuns.push(run);
            for (let i = 0; i < list.length; i++) {
                this.items.push(list[i]);
            }
        }
    }

    private uploadData(): void {
        const paintedCount = this.painted.length;
        const count = paintedCount + this.items.length;
        if (count === 0 && this.dataTexture) {
            return;
        }
        const texels = Math.max(count * 2, 1);
        const neededRows = Math.ceil(texels / 16);
        const grow = !this.dataTexture || neededRows > this.dataTextureRows;
        const rows = grow
            ? Math.max(neededRows, Math.max(16, Math.ceil(this.dataTextureRows * 1.5)))
            : this.dataTextureRows;
        const totalInts = rows * 16 * 4;
        if (this.data.length < totalInts) {
            this.data = new Int32Array(totalInts);
        }
        const data = this.data;
        for (let i = 0; i < count; i++) {
            const item = i < paintedCount ? this.painted[i] : this.items[i - paintedCount];
            const offset = i * 8;
            data[offset] = item.x;
            data[offset + 1] = item.y;
            data[offset + 2] = item.z;
            data[offset + 3] = (item.yaw & 0x7ff) | (item.plane << 11);
            data[offset + 4] = item.interactId;
            data[offset + 5] = item.interactType;
            data[offset + 6] = item.pitch;
            data[offset + 7] = 0;
        }

        const view = data.subarray(0, totalInts);
        if (grow) {
            this.dataTexture?.delete();
            this.dataTextureRows = rows;
            this.dataTexture = this.app.createTexture2D(view, 16, rows, {
                internalFormat: PicoGL.RGBA32I,
                minFilter: PicoGL.NEAREST,
                magFilter: PicoGL.NEAREST,
            });
        } else {
            this.dataTexture!.data(view);
        }
    }

    render(
        transparent: boolean,
        textureArray: Texture,
        textureMaterials: Texture,
        draw: DrawFunction,
    ): void {
        if (!this.dataTexture || this.pageRuns.length === 0) {
            return;
        }
        const ranges = this.rangeScratch;
        for (let r = 0; r < this.pageRuns.length; r++) {
            const run = this.pageRuns[r];
            const frames = transparent ? run.page.framesAlpha : run.page.frames;
            if (!frames) {
                continue;
            }
            const drawCall = run.page.drawCall;
            const rawCall = drawCall as unknown as {
                offsets: Int32Array;
                numElements: Int32Array;
                numInstances: Int32Array;
                numDraws: number;
                drawCountsFromVertexArray: boolean;
            };
            const count = run.count;
            if (rawCall.offsets.length < count) {
                rawCall.offsets = new Int32Array(Math.max(16, count, rawCall.offsets.length * 2));
            }
            if (rawCall.numElements.length < count) {
                rawCall.numElements = new Int32Array(
                    Math.max(16, count, rawCall.numElements.length * 2),
                );
            }
            if (rawCall.numInstances.length < count) {
                rawCall.numInstances = new Int32Array(
                    Math.max(16, count, rawCall.numInstances.length * 2),
                );
            }
            rawCall.numDraws = count;
            rawCall.drawCountsFromVertexArray = false;
            ranges.length = count;
            const itemStart = run.start - this.painted.length;
            for (let i = 0; i < count; i++) {
                const frame = frames[this.items[itemStart + i].frame];
                ranges[i] = frame;
                rawCall.offsets[i] = frame[0];
                rawCall.numElements[i] = frame[1];
                rawCall.numInstances[i] = frame[2] || 1;
            }
            drawCall
                .uniform("u_entityDataOffset", run.start)
                .texture("u_entityData", this.dataTexture)
                .texture("u_textures", textureArray)
                .texture("u_textureMaterials", textureMaterials);
            draw(drawCall, ranges);
        }
        ranges.length = 0;
    }

    // Draws the painted bodies, farthest first. Each paints its faces over one another in client
    // order, tested only against the depth of what is already drawn, then adds its own depth.
    // Needs blending on: transparent faces are painted in turn with the rest.
    renderPainted(textureArray: Texture, textureMaterials: Texture, draw: DrawFunction): void {
        const { painted, paintedRanges, dataTexture } = this;
        if (!dataTexture) {
            return;
        }
        let end = painted.length;
        while (end > 0) {
            // Bodies on the very same spot count as one, or they would show through each other.
            let start = end - 1;
            while (start > 0 && isSameSpot(painted[start - 1], painted[start])) {
                start--;
            }
            for (const depthOnly of PAINTED_DEPTH_PASSES) {
                this.app.depthMask(depthOnly);
                this.app.colorMask(!depthOnly, !depthOnly, !depthOnly, !depthOnly);
                for (let i = end - 1; i >= start; i--) {
                    this.singleRange[0] = paintedRanges[i];
                    const drawCall = painted[i].page
                        .paintedDrawCall!.uniform("u_entityDataOffset", i)
                        .texture("u_entityData", dataTexture)
                        .texture("u_textures", textureArray)
                        .texture("u_textureMaterials", textureMaterials)
                        .drawRanges(this.singleRange[0]);
                    draw(drawCall, this.singleRange);
                }
            }
            end = start;
        }
        this.app.depthMask(true);
        this.app.colorMask(true, true, true, true);
    }

    private evictPages(): void {
        if (this.pageBytes <= MAX_PAGE_BYTES || this.now - this.lastEvictAt < EVICT_INTERVAL_MS) {
            return;
        }
        this.lastEvictAt = this.now;
        const idle: EntityAnimPage[] = [];
        for (const page of this.pages.values()) {
            if (page instanceof EntityAnimPage && this.now - page.lastUsedAt > PAGE_IDLE_MS) {
                idle.push(page);
            }
        }
        idle.sort((a, b) => a.lastUsedAt - b.lastUsedAt);
        for (const page of idle) {
            if (this.pageBytes <= MAX_PAGE_BYTES * 0.75) {
                break;
            }
            page.delete();
            this.pages.delete(page.key);
            this.pageBytes -= page.byteSize;
        }
    }

    getPageCount(): number {
        let count = 0;
        for (const page of this.pages.values()) {
            if (page instanceof EntityAnimPage) {
                count++;
            }
        }
        return count;
    }

    delete(): void {
        this.deleted = true;
        for (const page of this.pages.values()) {
            if (page instanceof EntityAnimPage) {
                page.delete();
            }
        }
        this.pages.clear();
        this.failedKeys.length = 0;
        this.pageBytes = 0;
        this.painted.length = 0;
        this.paintedRanges.length = 0;
        this.paintedRangePool.length = 0;
        this.paintedCursor = 0;
        this.paintedIndexBuffer?.delete();
        this.paintedIndexBuffer = undefined;
        this.dataTexture?.delete();
        this.dataTexture = undefined;
        this.dataTextureRows = 0;
        this.items.length = 0;
        this.itemPool.length = 0;
        this.farLabels.length = 0;
        this.farLabelPool.length = 0;
        this.pageRuns.length = 0;
        this.runPool.length = 0;
        this.byPage.clear();
        this.pageListPool.length = 0;
        this.rangeScratch.length = 0;
        this.objDraws.length = 0;
        this.objPageKeys.clear();
        this.locPageKeys.clear();
        this.npcPageKeys.clear();
        this.spotPageKeys.clear();
        this.order.length = 0;
    }
}

function isSameSpot(a: RenderItem, b: RenderItem): boolean {
    return a.x === b.x && a.z === b.z && a.y === b.y;
}

export type GroundHeight = { y: number; plane: number };

// Writes into `out` when given: the per-frame callers pass one object they read at once, so a frame allocates none.
export function getGroundHeight(
    mapManager: MapManager<WebGLMapSquare>,
    level: number,
    fineX: number,
    fineZ: number,
    out?: GroundHeight,
): GroundHeight | undefined {
    const tileX = fineX >> 7;
    const tileZ = fineZ >> 7;
    const map = mapManager.getMap(tileX >> 6, tileZ >> 6);
    if (!map || !map.heightMapData) {
        return undefined;
    }
    const localX = tileX & 63;
    const localZ = tileZ & 63;
    let plane = level;
    if (plane < 3 && (map.getTileRenderFlag(1, localX, localZ) & 0x2) === 2) {
        plane++;
    }
    const y = map.getHeightInterp(plane, fineX & 0x1fff, fineZ & 0x1fff);
    if (!out) {
        return { y, plane };
    }
    out.y = y;
    out.plane = plane;
    return out;
}
