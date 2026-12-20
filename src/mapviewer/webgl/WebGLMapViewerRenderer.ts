import Denque from "denque";
import { vec2, vec4 } from "gl-matrix";
import type { Schema } from "leva/dist/declarations/src/types";
import {
    DrawCall,
    Framebuffer,
    App as PicoApp,
    PicoGL,
    Program,
    Renderbuffer,
    Texture,
    Timer,
    UniformBuffer,
    VertexArray,
    VertexBuffer,
} from "picogl";

import { OsrsMenuEntry } from "../../components/rs/menu/OsrsMenu";
import { WARM_RADIUS } from "../../live/CameraFlight";
import { LiveController } from "../../live/LiveController";
import { LiveEntity } from "../../live/LiveEntity";
import { GroundHeight, LiveEntityRenderer, getGroundHeight } from "../../live/LiveEntityRenderer";
import { LiveOverlay, OverlayExtra } from "../../live/LiveOverlay";
import { viewportRect } from "../../live/MultiLayout";
import { MultiView } from "../../live/MultiView";
import { WorldStateMaps } from "../../live/WorldStateMaps";
import { EMBED, FIRST_MAX_LEVEL, SQUARE_CACHE, postMultiStatus } from "../../live/embed";
import { createTextureArray } from "../../picogl/PicoTexture";
import { MenuTargetType } from "../../rs/MenuEntry";
import { Scene } from "../../rs/scene/Scene";
import { isTouchDevice, isWebGL2Supported, pixelRatio } from "../../util/DeviceUtil";
import { Camera } from "../Camera";
import { MapManager } from "../MapManager";
import { MapViewer } from "../MapViewer";
import { MapViewerRenderer } from "../MapViewerRenderer";
import { DrawRange, NULL_DRAW_RANGE } from "./DrawRange";
import { InteractType } from "./InteractType";
import { Interactions } from "./Interactions";
import { WebGLMapSquare } from "./WebGLMapSquare";
import { SdMapData } from "./loader/SdMapData";
import { SdMapDataLoader } from "./loader/SdMapDataLoader";
import { SdMapLoaderInput } from "./loader/SdMapLoaderInput";
import {
    FRAME_FXAA_PROGRAM,
    FRAME_PROGRAM,
    createEntityProgram,
    createMainProgram,
    createNpcProgram,
} from "./shaders/Shaders";

// Render settings: rendered pixels per CSS pixel ("Native" only differs on hi-dpi screens).
const RESOLUTION_OPTIONS: Record<string, number> = {
    ...(pixelRatio !== 1 ? { Native: pixelRatio } : {}),
    "1x": 1,
    "0.75x": 0.75,
    "0.5x": 0.5,
};

const MAX_TEXTURES = 2048;
const TEXTURE_SIZE = 128;

// Time a frame may spend on map square uploads. One square per frame limits a follow change to
// 20 squares a second at 20 frames a second.
const SQUARE_UPLOAD_BUDGET_MS = 6;
// Multi-view warms up to 16 viewports concurrently; allow a wider upload burst while blank tiles remain.
const MULTI_UPLOAD_BUDGET_MS = 18;

// Multi-view: the depth a pane's part of the framebuffer is cleared to.
const FAR_DEPTH = new Float32Array([1]);

const INTERACT_BUFFER_COUNT = 2;
const INTERACTION_RADIUS = 5;

interface ColorRgb {
    r: number;
    g: number;
    b: number;
}

enum TextureFilterMode {
    DISABLED,
    BILINEAR,
    TRILINEAR,
    ANISOTROPIC_2X,
    ANISOTROPIC_4X,
    ANISOTROPIC_8X,
    ANISOTROPIC_16X,
}

function getMaxAnisotropy(mode: TextureFilterMode): number {
    switch (mode) {
        case TextureFilterMode.ANISOTROPIC_2X:
            return 2;
        case TextureFilterMode.ANISOTROPIC_4X:
            return 4;
        case TextureFilterMode.ANISOTROPIC_8X:
            return 8;
        case TextureFilterMode.ANISOTROPIC_16X:
            return 16;
        default:
            return 1;
    }
}

function optimizeAssumingFlatsHaveSameFirstAndLastData(gl: WebGL2RenderingContext) {
    const epv = gl.getExtension("WEBGL_provoking_vertex");
    if (epv) {
        epv.provokingVertexWEBGL(epv.FIRST_VERTEX_CONVENTION_WEBGL);
    }
}

export class WebGLMapViewerRenderer extends MapViewerRenderer<WebGLMapSquare> {
    dataLoader = new SdMapDataLoader();

    app!: PicoApp;
    gl!: WebGL2RenderingContext;

    timer!: Timer;

    hasMultiDraw: boolean = false;

    quadPositions?: VertexBuffer;
    quadArray?: VertexArray;

    // Shaders
    shadersPromise?: Promise<Program[]>;
    mainProgram?: Program;
    mainAlphaProgram?: Program;
    npcProgram?: Program;
    entityProgram?: Program;
    frameProgram?: Program;
    frameFxaaProgram?: Program;

    // Uniforms
    sceneUniformBuffer?: UniformBuffer;

    cameraPosUni: vec2 = vec2.fromValues(0, 0);
    resolutionUni: vec2 = vec2.fromValues(0, 0);

    // Framebuffers
    needsFramebufferUpdate: boolean = false;
    private needsFramebufferResize: boolean = true;

    colorTarget?: Renderbuffer;
    interactTarget?: Renderbuffer;
    depthTarget?: Renderbuffer;
    framebuffer?: Framebuffer;

    textureColorTarget?: Texture;
    textureFramebuffer?: Framebuffer;

    interactColorTarget?: Texture;
    interactFramebuffer?: Framebuffer;

    // Textures
    textureFilterMode: TextureFilterMode = TextureFilterMode.ANISOTROPIC_16X;

    textureArray?: Texture;
    textureMaterials?: Texture;

    textureIds: number[] = [];
    loadedTextureIds: Set<number> = new Set();

    mapsToLoad: Denque<SdMapData> = new Denque();

    frameDrawCall?: DrawCall;
    frameFxaaDrawCall?: DrawCall;

    // Settings
    // The highest floor drawn. Every map square holds all floors and the shader hides those above this.
    maxLevel: number = FIRST_MAX_LEVEL ?? Scene.MAX_LEVELS - 1;
    // The "Max Level" slider; "Follow Level" overrides it while following a player.
    // A floor limit from the embedding page (?ml= or a {maxLevel} message) sets the slider and turns
    // "Follow Level" off: the page owns the floor.
    manualMaxLevel: number = FIRST_MAX_LEVEL ?? Scene.MAX_LEVELS - 1;
    followLevel: boolean = FIRST_MAX_LEVEL === undefined;

    skyColor: vec4 = vec4.fromValues(0, 0, 0, 1);
    fogDepth: number = 16;

    // 1.0 is the client's darkest setting; each Brightness step brightens by 0.1.
    brightness: number = 0.8;
    colorBanding: number = 255;

    smoothTerrain: boolean = false;

    cullBackFace: boolean = true;

    msaaEnabled: boolean = false;
    fxaaEnabled: boolean = false;

    loadNpcs: boolean = true;

    // State
    lastClientTick: number = 0;
    lastTick: number = 0;

    interactions: Interactions[];
    hoveredMapIds: Set<number> = new Set();
    closestInteractIndices: Map<number, number[]> = new Map();
    interactBuffer?: Float32Array;

    npcRenderCount: number = 0;
    npcRenderData: Uint16Array = new Uint16Array(16 * 4);

    npcDataTextureBuffer: (Texture | undefined)[] = new Array(5);

    // Live world feed entities
    liveRenderer?: LiveEntityRenderer;
    liveRendererController?: LiveController;
    // Set while the entity renderer draws multi-view panes.
    private liveRendererMulti?: MultiView;
    // The cameras and target positions of placed panes drawn this frame (kept between frames).
    private readonly multiCameras: Camera[] = [];
    private readonly multiTargets: [number, number][] = [];
    private readonly multiOverlays: HTMLCanvasElement[] = [];
    // Applies the zone state (locs, projectiles, map anims) to the map squares.
    worldStateMaps?: WorldStateMaps;
    private worldStateManagers: MapManager<WebGLMapSquare>[] = [];
    liveOverlay: LiveOverlay = new LiveOverlay();
    // Places the embedding page may follow next ({warm} message), and the one loaded last.
    private warmTiles: [number, number][] = [];
    private warmNext: number = -1;

    constructor(public mapViewer: MapViewer) {
        super(mapViewer);
        this.interactions = new Array(INTERACT_BUFFER_COUNT);
        for (let i = 0; i < INTERACT_BUFFER_COUNT; i++) {
            this.interactions[i] = new Interactions(INTERACTION_RADIUS);
        }
    }

    static isSupported(): boolean {
        return isWebGL2Supported;
    }

    async init(): Promise<void> {
        await super.init();

        this.app = PicoGL.createApp(this.canvas);
        this.gl = this.app.gl as WebGL2RenderingContext;

        // https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices#use_webgl_provoking_vertex_when_its_available
        optimizeAssumingFlatsHaveSameFirstAndLastData(this.gl);

        this.timer = this.app.createTimer();

        // hack to get the right multi draw extension for picogl
        const state: any = this.app.state;
        const ext = this.gl.getExtension("WEBGL_multi_draw");
        PicoGL.WEBGL_INFO.MULTI_DRAW_INSTANCED = ext;
        state.extensions.multiDrawInstanced = ext;

        this.hasMultiDraw = !!PicoGL.WEBGL_INFO.MULTI_DRAW_INSTANCED;

        this.mapViewer.workerPool.initLoader(this.dataLoader);

        this.gl.getExtension("EXT_float_blend");

        this.app.enable(PicoGL.CULL_FACE);
        this.app.enable(PicoGL.DEPTH_TEST);
        this.app.depthFunc(PicoGL.LEQUAL);
        this.app.enable(PicoGL.BLEND);
        this.app.blendFunc(PicoGL.SRC_ALPHA, PicoGL.ONE_MINUS_SRC_ALPHA);
        this.app.clearColor(0.0, 0.0, 0.0, 1.0);

        this.quadPositions = this.app.createVertexBuffer(
            PicoGL.FLOAT,
            2,
            new Float32Array([-1, 1, -1, -1, 1, -1, -1, 1, 1, -1, 1, 1]),
        );
        this.quadArray = this.app.createVertexArray().vertexAttributeBuffer(0, this.quadPositions);

        this.shadersPromise = this.initShaders();

        this.sceneUniformBuffer = this.app.createUniformBuffer([
            PicoGL.FLOAT_MAT4, // mat4 u_viewProjMatrix;
            PicoGL.FLOAT_MAT4, // mat4 u_viewMatrix;
            PicoGL.FLOAT_MAT4, // mat4 u_projectionMatrix;
            PicoGL.FLOAT_VEC4, // vec4 u_skyColor;
            PicoGL.FLOAT_VEC2, // vec2 u_cameraPos;
            PicoGL.FLOAT, // float u_renderDistance;
            PicoGL.FLOAT, // float u_fogDepth;
            PicoGL.FLOAT, // float u_currentTime;
            PicoGL.FLOAT, // float u_brightness;
            PicoGL.FLOAT, // float u_colorBanding;
            PicoGL.FLOAT, // float u_isNewTextureAnim;
            PicoGL.FLOAT, // float u_maxPlane;
        ]);

        this.initFramebuffers();

        this.initTextures();

        if (process.env.NODE_ENV === "development") {
            console.log("Renderer init");
        }
    }

    async initShaders(): Promise<Program[]> {
        const hasMultiDraw = this.hasMultiDraw;

        const programs = await this.app.createPrograms(
            createMainProgram(hasMultiDraw, false),
            createMainProgram(hasMultiDraw, true),
            createNpcProgram(hasMultiDraw, true),
            FRAME_PROGRAM,
            FRAME_FXAA_PROGRAM,
            createEntityProgram(hasMultiDraw),
        );

        const [
            mainProgram,
            mainAlphaProgram,
            npcProgram,
            frameProgram,
            frameFxaaProgram,
            entityProgram,
        ] = programs;
        this.mainProgram = mainProgram;
        this.mainAlphaProgram = mainAlphaProgram;
        this.npcProgram = npcProgram;
        this.entityProgram = entityProgram;
        this.frameProgram = frameProgram;
        this.frameFxaaProgram = frameFxaaProgram;

        this.frameDrawCall = this.app.createDrawCall(frameProgram, this.quadArray);
        this.frameFxaaDrawCall = this.app.createDrawCall(frameFxaaProgram, this.quadArray);

        return programs;
    }

    initFramebuffers(): void {
        this.initFramebuffer();

        this.textureColorTarget = this.app.createTexture2D(this.app.width, this.app.height, {
            minFilter: PicoGL.LINEAR,
            magFilter: PicoGL.LINEAR,
        });
        this.textureFramebuffer = this.app
            .createFramebuffer()
            .colorTarget(0, this.textureColorTarget);

        // Interact
        this.interactColorTarget = this.app.createTexture2D(this.app.width, this.app.height, {
            internalFormat: PicoGL.RGBA32F,
            type: PicoGL.FLOAT,
            minFilter: PicoGL.NEAREST,
            magFilter: PicoGL.NEAREST,
        });
        this.interactFramebuffer = this.app
            .createFramebuffer()
            .colorTarget(0, this.interactColorTarget);
    }

    initFramebuffer(): void {
        this.framebuffer?.delete();
        this.colorTarget?.delete();
        this.interactTarget?.delete();
        this.depthTarget?.delete();

        let samples = 0;
        if (this.msaaEnabled) {
            samples = this.gl.getParameter(PicoGL.MAX_SAMPLES);
        }

        this.colorTarget = this.app.createRenderbuffer(
            this.app.width,
            this.app.height,
            PicoGL.RGBA8,
            samples,
        );
        this.interactTarget = this.app.createRenderbuffer(
            this.app.width,
            this.app.height,
            PicoGL.RGBA32F,
            samples,
        );
        this.depthTarget = this.app.createRenderbuffer(
            this.app.width,
            this.app.height,
            PicoGL.DEPTH_COMPONENT24,
            samples,
        );
        this.framebuffer = this.app
            .createFramebuffer()
            .colorTarget(0, this.colorTarget)
            .colorTarget(1, this.interactTarget)
            .depthTarget(this.depthTarget);

        this.needsFramebufferUpdate = false;
    }

    override initCache(): void {
        super.initCache();
        if (this.app) {
            this.initTextures();
        }
        if (process.env.NODE_ENV === "development") {
            console.log("Renderer initCache", this.app);
        }
    }

    initTextures(): void {
        const textureLoader = this.mapViewer.textureLoader;

        const allTextureIds = textureLoader.getTextureIds();

        this.textureIds = allTextureIds
            .filter((id) => textureLoader.isSd(id))
            .slice(0, MAX_TEXTURES - 1);

        this.initTextureArray();
        this.initMaterialsTexture();

        if (process.env.NODE_ENV === "development") {
            console.log("init textures", this.textureIds, allTextureIds.length);
        }
    }

    initTextureArray() {
        if (this.textureArray) {
            this.textureArray.delete();
            this.textureArray = undefined;
        }
        this.loadedTextureIds.clear();

        if (process.env.NODE_ENV === "development") {
            console.time("load textures");
        }

        const pixelCount = TEXTURE_SIZE * TEXTURE_SIZE;

        const textureCount = this.textureIds.length;
        const pixels = new Int32Array((textureCount + 1) * pixelCount);

        // White texture
        pixels.fill(0xffffffff, 0, pixelCount);

        const cacheInfo = this.mapViewer.loadedCache.info;

        let maxPreloadTextures = textureCount;
        // we should check if the texture loader is procedural instead
        if (cacheInfo.game === "runescape" && cacheInfo.revision >= 508) {
            maxPreloadTextures = 64;
        }

        for (let i = 0; i < Math.min(textureCount, maxPreloadTextures); i++) {
            const textureId = this.textureIds[i];
            try {
                const texturePixels = this.mapViewer.textureLoader.getPixelsArgb(
                    textureId,
                    TEXTURE_SIZE,
                    true,
                    1.0,
                );
                pixels.set(texturePixels, (i + 1) * pixelCount);
            } catch (e) {
                console.error("Failed loading texture", textureId, e);
            }
            this.loadedTextureIds.add(textureId);
        }

        this.textureArray = createTextureArray(
            this.app,
            new Uint8Array(pixels.buffer),
            TEXTURE_SIZE,
            TEXTURE_SIZE,
            textureCount + 1,
            {},
        );

        this.updateTextureFiltering();

        if (process.env.NODE_ENV === "development") {
            console.timeEnd("load textures");
        }
    }

    updateTextureFiltering(): void {
        if (!this.textureArray) {
            throw new Error("Texture array is not initialized");
        }

        this.textureArray.bind(0);

        if (this.textureFilterMode === TextureFilterMode.DISABLED) {
            this.gl.texParameteri(
                PicoGL.TEXTURE_2D_ARRAY,
                PicoGL.TEXTURE_MIN_FILTER,
                PicoGL.NEAREST,
            );
            this.gl.texParameteri(
                PicoGL.TEXTURE_2D_ARRAY,
                PicoGL.TEXTURE_MAG_FILTER,
                PicoGL.NEAREST,
            );
        } else if (this.textureFilterMode === TextureFilterMode.BILINEAR) {
            this.gl.texParameteri(
                PicoGL.TEXTURE_2D_ARRAY,
                PicoGL.TEXTURE_MIN_FILTER,
                PicoGL.LINEAR_MIPMAP_NEAREST,
            );
            this.gl.texParameteri(
                PicoGL.TEXTURE_2D_ARRAY,
                PicoGL.TEXTURE_MAG_FILTER,
                PicoGL.LINEAR,
            );
        } else {
            this.gl.texParameteri(
                PicoGL.TEXTURE_2D_ARRAY,
                PicoGL.TEXTURE_MIN_FILTER,
                PicoGL.LINEAR_MIPMAP_LINEAR,
            );
            this.gl.texParameteri(
                PicoGL.TEXTURE_2D_ARRAY,
                PicoGL.TEXTURE_MAG_FILTER,
                PicoGL.LINEAR,
            );
        }

        const maxAnisotropy = Math.min(
            getMaxAnisotropy(this.textureFilterMode),
            PicoGL.WEBGL_INFO.MAX_TEXTURE_ANISOTROPY,
        );

        this.gl.texParameteri(
            PicoGL.TEXTURE_2D_ARRAY,
            PicoGL.TEXTURE_MAX_ANISOTROPY_EXT,
            maxAnisotropy,
        );
    }

    updateTextureArray(textures: Map<number, Int32Array>): void {
        if (!this.textureArray) {
            throw new Error("Texture array is not initialized");
        }
        let updatedCount = 0;
        for (const [id, pixels] of textures) {
            if (this.loadedTextureIds.has(id)) {
                continue;
            }
            const index = this.textureIds.indexOf(id) + 1;

            this.textureArray.bind(0);
            this.gl.texSubImage3D(
                PicoGL.TEXTURE_2D_ARRAY,
                0,
                0,
                0,
                index,
                TEXTURE_SIZE,
                TEXTURE_SIZE,
                1,
                PicoGL.RGBA,
                PicoGL.UNSIGNED_BYTE,
                new Uint8Array(pixels.buffer),
            );
            this.loadedTextureIds.add(id);
            updatedCount++;
        }
        if (updatedCount > 0) {
            this.gl.generateMipmap(PicoGL.TEXTURE_2D_ARRAY);
        }
    }

    initMaterialsTexture(): void {
        if (this.textureMaterials) {
            this.textureMaterials.delete();
            this.textureMaterials = undefined;
        }

        const textureCount = this.textureIds.length + 1;

        const data = new Int8Array(textureCount * 4);
        for (let i = 0; i < this.textureIds.length; i++) {
            const id = this.textureIds[i];
            try {
                const material = this.mapViewer.textureLoader.getMaterial(id);

                const index = (i + 1) * 4;
                data[index] = material.animU;
                data[index + 1] = material.animV;
                data[index + 2] = material.alphaCutOff * 255;
            } catch (e) {
                console.error("Failed loading texture", id, e);
            }
        }

        this.textureMaterials = this.app.createTexture2D(data, textureCount, 1, {
            minFilter: PicoGL.NEAREST,
            magFilter: PicoGL.NEAREST,
            internalFormat: PicoGL.RGBA8I,
        });
    }

    getControls(folderFn?: (schema: Schema, opts?: { collapsed?: boolean }) => any): Schema {
        const aaControls: Schema = {
            MSAA: {
                value: this.msaaEnabled,
                onChange: (v: boolean) => {
                    this.setMsaa(v);
                },
            },
            FXAA: {
                value: this.fxaaEnabled,
                onChange: (v: boolean) => {
                    this.setFxaa(v);
                },
            },
        };
        return {
            "Max Level": {
                value: this.manualMaxLevel,
                min: 0,
                max: 3,
                step: 1,
                onChange: (v: number) => {
                    this.manualMaxLevel = v;
                    this.updateFollowLevel();
                },
            },
            "Follow Level": {
                value: this.followLevel,
                onChange: (v: boolean) => {
                    this.followLevel = v;
                    this.updateFollowLevel();
                },
            },
            Sky: {
                r: this.skyColor[0] * 255,
                g: this.skyColor[1] * 255,
                b: this.skyColor[2] * 255,
                onChange: (v: ColorRgb) => {
                    this.setSkyColor(v.r, v.g, v.b);
                },
            },
            "Fog Depth": {
                value: this.fogDepth,
                min: 0,
                max: 256,
                step: 8,
                onChange: (v: number) => {
                    this.fogDepth = v;
                },
            },
            Brightness: {
                value: Math.round((1.0 - this.brightness) * 10),
                min: 0,
                max: 4,
                step: 1,
                onChange: (v: number) => {
                    this.brightness = 1.0 - v * 0.1;
                },
            },
            Resolution: {
                value: this.resolutionScale,
                options: RESOLUTION_OPTIONS,
                onChange: (v: number) => {
                    this.resolutionScale = v;
                },
            },
            "Color Banding": {
                value: 50,
                min: 0,
                max: 100,
                step: 1,
                onChange: (v: number) => {
                    this.colorBanding = 255 - v * 2;
                },
            },
            "Texture Filtering": {
                value: this.textureFilterMode,
                options: {
                    Disabled: TextureFilterMode.DISABLED,
                    Bilinear: TextureFilterMode.BILINEAR,
                    Trilinear: TextureFilterMode.TRILINEAR,
                    "Anisotropic 2x": TextureFilterMode.ANISOTROPIC_2X,
                    "Anisotropic 4x": TextureFilterMode.ANISOTROPIC_4X,
                    "Anisotropic 8x": TextureFilterMode.ANISOTROPIC_8X,
                    "Anisotropic 16x": TextureFilterMode.ANISOTROPIC_16X,
                },
                onChange: (v: TextureFilterMode) => {
                    if (v === this.textureFilterMode) {
                        return;
                    }
                    this.textureFilterMode = v;
                    this.updateTextureFiltering();
                },
            },
            "Anti-Aliasing": folderFn ? folderFn(aaControls, { collapsed: true }) : aaControls,
        };
    }

    override async queueLoadMap(mapX: number, mapY: number): Promise<void> {
        // A load from before clearMaps() is dropped: the maps were cleared under it, and the same square may be
        // loading again for the new settings.
        const generation = this.mapManager.generation;
        try {
            const mapData = await this.mapViewer.workerPool.queueLoad<
                SdMapLoaderInput,
                SdMapData | undefined,
                SdMapDataLoader
            >(this.dataLoader, {
                mapX,
                mapY,
                maxLevel: Scene.MAX_LEVELS - 1,
                loadNpcs: this.loadNpcs,
                smoothTerrain: this.smoothTerrain,
                minimizeDrawCalls: !this.hasMultiDraw,
                loadedTextureIds: this.loadedTextureIds,
            });

            const outcome = !mapData
                ? "empty"
                : this.isValidMapData(mapData)
                  ? "loaded"
                  : "invalid";
            if (
                this.mapManager.finishLoad(generation, mapX, mapY, outcome) &&
                outcome === "loaded"
            ) {
                this.mapsToLoad.push(mapData!);
            }
        } catch (err) {
            if (this.mapManager.finishLoad(generation, mapX, mapY, "failed")) {
                console.error(`Failed loading map square ${mapX},${mapY}`, err);
            }
        }
    }

    loadMap(
        mainProgram: Program,
        mainAlphaProgram: Program,
        npcProgram: Program,
        textureArray: Texture,
        textureMaterials: Texture,
        sceneUniformBuffer: UniformBuffer,
        mapData: SdMapData,
        time: number,
    ): void {
        const { mapX, mapY } = mapData;

        this.mapViewer.setMapImageUrl(
            mapX,
            mapY,
            URL.createObjectURL(mapData.minimapBlob),
            true,
            false,
        );

        const frameCount = this.stats.frameCount;
        const square = WebGLMapSquare.load(
            this.mapViewer.seqTypeLoader,
            this.mapViewer.npcTypeLoader,
            this.mapViewer.basTypeLoader,
            this.app,
            mainProgram,
            mainAlphaProgram,
            npcProgram,
            textureArray,
            textureMaterials,
            sceneUniformBuffer,
            mapData,
            time,
            frameCount,
        );
        this.mapManager.addMap(mapX, mapY, square);
        this.worldStateMaps?.onSquareLoaded(square);

        this.updateTextureArray(mapData.loadedTextures);
    }

    override setWarmTiles(tiles: [number, number][]): void {
        this.warmTiles = tiles;
        this.warmNext = -1;
    }

    // Idle work: when nothing is loading, load the squares around the next place the page listed.
    private warmStep(live: LiveController): void {
        const tiles = this.warmTiles;
        const maps = this.mapManager;
        if (
            tiles.length === 0 ||
            live.inFlight ||
            maps.loadingMapIds.size > 0 ||
            this.mapsToLoad.length > 0 ||
            maps.blankOnScreen > 0
        ) {
            return;
        }
        this.warmNext = (this.warmNext + 1) % tiles.length;
        maps.prefetch(tiles[this.warmNext][0], tiles[this.warmNext][1], WARM_RADIUS);
    }

    isValidMapData(mapData: SdMapData): boolean {
        return (
            mapData.cacheName === this.mapViewer.loadedCache.info.name &&
            mapData.maxLevel === Scene.MAX_LEVELS - 1 &&
            mapData.loadNpcs === this.loadNpcs &&
            mapData.smoothTerrain === this.smoothTerrain
        );
    }

    clearMaps(): void {
        this.mapManager.cleanUp();
        this.mapsToLoad.clear();
    }

    // With "Follow Level" on, show only up to the followed player's floor, so their roof and
    // the floors above them don't hide them; otherwise use the slider.
    updateFollowLevel(): void {
        const live = this.mapViewer.live;
        if (this.followLevel && live?.isFollowing()) {
            const level = live.getFollowedLevel();
            if (level !== undefined) {
                this.setMaxLevel(level);
            }
            // Level unknown while flying to them: keep the current one.
            return;
        }
        this.setMaxLevel(this.manualMaxLevel);
    }

    // A floor change reloads nothing: the squares hold every floor and u_maxPlane hides the rest.
    setMaxLevel(maxLevel: number): void {
        this.maxLevel = maxLevel;
    }

    override setFloorLimit(level: number): void {
        this.manualMaxLevel = level;
        this.followLevel = false;
        this.setMaxLevel(level);
    }

    setSkyColor(r: number, g: number, b: number) {
        this.skyColor[0] = r / 255;
        this.skyColor[1] = g / 255;
        this.skyColor[2] = b / 255;
    }

    setMsaa(enabled: boolean): void {
        const updated = this.msaaEnabled !== enabled;
        this.msaaEnabled = enabled;
        if (updated) {
            this.needsFramebufferUpdate = true;
        }
    }

    setFxaa(enabled: boolean): void {
        this.fxaaEnabled = enabled;
    }

    setLoadNpcs(enabled: boolean): void {
        const updated = this.loadNpcs !== enabled;
        this.loadNpcs = enabled;
        if (updated) {
            this.clearMaps();
        }
    }

    override getGroundHeight(tileX: number, tileZ: number): number | undefined {
        const fineX = Math.floor(tileX * 128);
        const fineZ = Math.floor(tileZ * 128);
        const map = this.mapManager.getMap(fineX >> 13, fineZ >> 13);
        if (!map || !map.heightMapData) {
            return undefined;
        }
        const level = this.mapViewer.live?.isFollowing()
            ? (this.mapViewer.live.getFollowedLevel() ?? 0)
            : 0;
        return map.getHeightInterp(Math.max(0, Math.min(3, level)), fineX & 0x1fff, fineZ & 0x1fff);
    }

    override onResize(width: number, height: number): void {
        this.app.resize(width, height);
        this.needsFramebufferResize = true;
    }

    override render(time: number, deltaTime: number, resized: boolean): void {
        if (this.mapViewer.multi) {
            this.renderMulti(time, deltaTime, resized);
            return;
        }
        if (this.liveRendererMulti) {
            this.leaveMulti();
        }
        const showDebugTimer = this.mapViewer.inputManager.isKeyDown("KeyY");

        if (showDebugTimer) {
            this.timer.start();
        }

        const frameCount = this.stats.frameCount;

        const timeSec = time / 1000;

        const tick = Math.floor(timeSec / 0.6);
        const ticksElapsed = Math.min(tick - this.lastTick, 1);
        if (ticksElapsed > 0) {
            this.lastTick = tick;
        }

        const clientTick = Math.floor(timeSec / 0.02);
        const clientTicksElapsed = Math.min(clientTick - this.lastClientTick, 50);
        if (clientTicksElapsed > 0) {
            this.lastClientTick = clientTick;
        }

        if (this.needsFramebufferUpdate) {
            this.initFramebuffer();
        }

        if (
            !this.mainProgram ||
            !this.mainAlphaProgram ||
            !this.npcProgram ||
            !this.sceneUniformBuffer ||
            !this.framebuffer ||
            !this.textureFramebuffer ||
            !this.frameDrawCall ||
            !this.interactFramebuffer ||
            !this.textureArray ||
            !this.textureMaterials
        ) {
            return;
        }

        // Shader compilation can postpone rendering past the frame that resized the canvas.
        if (resized || this.needsFramebufferResize) {
            this.framebuffer.resize();
            this.textureFramebuffer.resize();
            this.interactFramebuffer.resize();

            this.resolutionUni[0] = this.app.width;
            this.resolutionUni[1] = this.app.height;
            this.needsFramebufferResize = false;
        }

        const inputManager = this.mapViewer.inputManager;
        const camera = this.mapViewer.camera;

        // Moving the camera yourself (WASD, up/down, gamepad stick, two-finger drag) stops following;
        // rotating doesn't, it orbits the followed player instead.
        const cameraX = camera.pos[0];
        const cameraY = camera.pos[1];
        const cameraZ = camera.pos[2];
        // While following, a pinch must not pan by its midpoint drift.
        inputManager.guardTouchPan = !!this.mapViewer.live?.isFollowing();
        this.handleInput(deltaTime);
        const wheelDelta = inputManager.takeWheelDelta();
        const live = this.mapViewer.live;
        if (live?.isFollowing()) {
            if (
                camera.pos[0] !== cameraX ||
                camera.pos[1] !== cameraY ||
                camera.pos[2] !== cameraZ
            ) {
                live.unfollow(true);
            } else {
                live.zoom(wheelDelta);
            }
        } else {
            this.handleWheelInput(wheelDelta);
        }

        this.updateLive(clientTicksElapsed);
        this.updateWorldState();
        this.updateFollowLevel();
        this.updateRenderDistance(deltaTime);

        camera.update(this.app.width, this.app.height);

        const renderDistance = this.mapViewer.renderDistance;
        // Fog deepens with the distance, so a far view fades out instead of ending at a wall.
        const fogDepth = Math.max(this.fogDepth, renderDistance / 8);

        const mapManagerStart = performance.now();
        this.mapManager.update(camera, frameCount, renderDistance, this.mapViewer.unloadDistance);
        const mapManagerTime = performance.now() - mapManagerStart;

        this.cameraPosUni[0] = camera.getPosX();
        this.cameraPosUni[1] = camera.getPosZ();

        this.sceneUniformBuffer
            .set(0, camera.viewProjMatrix as Float32Array)
            .set(1, camera.viewMatrix as Float32Array)
            .set(2, camera.projectionMatrix as Float32Array)
            .set(3, this.skyColor as Float32Array)
            .set(4, this.cameraPosUni as Float32Array)
            .set(5, renderDistance as any)
            .set(6, fogDepth as any)
            .set(7, timeSec as any)
            .set(8, this.brightness as any)
            .set(9, this.colorBanding as any)
            .set(10, this.mapViewer.isNewTextureAnim as any)
            .set(11, this.maxLevel as any)
            .update();

        const currInteractions = this.interactions[frameCount % this.interactions.length];

        const interactionsStart = performance.now();
        if (!inputManager.isPointerLock()) {
            this.checkInteractions(currInteractions);
        } else if (this.hoveredMapIds.size > 0) {
            this.hoveredMapIds.clear();
        }
        const interactionsTime = performance.now() - interactionsStart;

        if (this.cullBackFace) {
            this.app.enable(PicoGL.CULL_FACE);
        } else {
            this.app.disable(PicoGL.CULL_FACE);
        }

        this.app.enable(PicoGL.DEPTH_TEST);
        this.app.depthMask(true);

        this.app.drawFramebuffer(this.framebuffer);

        this.app.clearColor(0.0, 0.0, 0.0, 1.0);
        this.app.clear();
        this.gl.clearBufferfv(PicoGL.COLOR, 0, this.skyColor);

        const tickStart = performance.now();
        this.tickPass(timeSec, ticksElapsed, clientTicksElapsed);
        if (live && this.liveRenderer) {
            this.liveRenderer.showPlayers = live.options.showPlayers;
            this.liveRenderer.showNpcs = live.options.showNpcs;
            this.liveRenderer.prepare(this.maxLevel, camera, renderDistance);
        }
        const tickTime = performance.now() - tickStart;

        const npcDataTextureIndex = this.updateNpcDataTexture();
        const npcDataTexture = this.npcDataTextureBuffer[npcDataTextureIndex];

        this.app.disable(PicoGL.BLEND);
        const opaquePassStart = performance.now();
        this.renderOpaquePass();
        const opaquePassTime = performance.now() - opaquePassStart;
        const opaqueNpcPassStart = performance.now();
        this.renderOpaqueNpcPass(npcDataTextureIndex, npcDataTexture);
        this.liveRenderer?.render(false, this.textureArray, this.textureMaterials, this.drawBound);
        const opaqueNpcPassTime = performance.now() - opaqueNpcPassStart;

        this.app.enable(PicoGL.BLEND);
        this.liveRenderer?.renderPainted(this.textureArray, this.textureMaterials, this.drawBound);
        const transparentPassStart = performance.now();
        this.renderTransparentPass();
        const transparentPassTime = performance.now() - transparentPassStart;
        const transparentNpcPassStart = performance.now();
        this.renderTransparentNpcPass(npcDataTextureIndex, npcDataTexture);
        this.liveRenderer?.render(true, this.textureArray, this.textureMaterials, this.drawBound);
        const transparentNpcPassTime = performance.now() - transparentNpcPassStart;

        // Can't sample from renderbuffer so blit to a texture for sampling.
        this.app.readFramebuffer(this.framebuffer);

        this.app.drawFramebuffer(this.textureFramebuffer);
        this.gl.readBuffer(PicoGL.COLOR_ATTACHMENT0);
        this.app.blitFramebuffer(PicoGL.COLOR_BUFFER_BIT);

        if (!EMBED && !inputManager.isPointerLock()) {
            const mouseX = inputManager.mouseX;
            const mouseY = inputManager.mouseY;
            if (mouseX !== -1 && mouseY !== -1) {
                if (this.msaaEnabled) {
                    // TODO: reading from the multisampled framebuffer is not accurate
                    this.app.drawFramebuffer(this.interactFramebuffer);
                    this.gl.readBuffer(PicoGL.COLOR_ATTACHMENT1);
                    this.app.blitFramebuffer(PicoGL.COLOR_BUFFER_BIT);

                    this.app.readFramebuffer(this.interactFramebuffer);
                    this.gl.readBuffer(PicoGL.COLOR_ATTACHMENT0);
                } else {
                    this.gl.readBuffer(PicoGL.COLOR_ATTACHMENT1);
                }

                currInteractions.read(
                    this.gl,
                    (mouseX * this.resolutionScale) | 0,
                    (mouseY * this.resolutionScale) | 0,
                );
            }
        }

        this.app.disable(PicoGL.DEPTH_TEST);
        this.app.depthMask(false);

        this.app.disable(PicoGL.BLEND);

        this.app.clearMask(PicoGL.COLOR_BUFFER_BIT | PicoGL.DEPTH_BUFFER_BIT);
        this.app.clearColor(0.0, 0.0, 0.0, 1.0);
        this.app.defaultDrawFramebuffer().clear();

        if (this.frameFxaaDrawCall && this.fxaaEnabled) {
            this.frameFxaaDrawCall.uniform("u_resolution", this.resolutionUni);
            this.frameFxaaDrawCall.texture("u_frame", this.textureFramebuffer.colorAttachments[0]);
            this.frameFxaaDrawCall.draw();
        } else {
            this.frameDrawCall.texture("u_frame", this.textureFramebuffer.colorAttachments[0]);
            this.frameDrawCall.draw();
        }

        if (live && this.liveRenderer) {
            this.liveOverlay.draw(
                live,
                camera,
                this.getLiveGroundY,
                this.maxLevel,
                renderDistance,
                fogDepth,
                this.liveRenderer.farLabels,
                this.overlayExtra,
            );
        }
        this.flushCaptures([this.liveOverlay.canvas]);

        // Load new map squares: as many as fit in the upload budget, at least one per frame.
        for (const uploadStart = performance.now(); ;) {
            const mapData = this.mapsToLoad.shift();
            if (!mapData) {
                break;
            }
            if (this.isValidMapData(mapData)) {
                this.loadMap(
                    this.mainProgram,
                    this.mainAlphaProgram,
                    this.npcProgram,
                    this.textureArray,
                    this.textureMaterials,
                    this.sceneUniformBuffer,
                    mapData,
                    timeSec,
                );
            } else {
                this.mapManager.cancelWorker(mapData.mapX, mapData.mapY);
            }
            if (performance.now() - uploadStart > SQUARE_UPLOAD_BUDGET_MS) {
                break;
            }
        }

        if (showDebugTimer) {
            this.timer.end();
        }

        if (this.mapViewer.inputManager.isKeyDown("KeyH")) {
            this.mapViewer.debugText = `MapManager: ${mapManagerTime.toFixed(2)}ms`;
        }
        if (this.mapViewer.inputManager.isKeyDown("KeyJ")) {
            this.mapViewer.debugText = `Interactions: ${interactionsTime.toFixed(2)}ms`;
        }
        if (this.mapViewer.inputManager.isKeyDown("KeyK")) {
            this.mapViewer.debugText = `Tick: ${tickTime.toFixed(2)}ms`;
        }
        if (this.mapViewer.inputManager.isKeyDown("KeyL")) {
            this.mapViewer.debugText = `Opaque Pass: ${opaquePassTime.toFixed(2)}ms`;
        }
        if (this.mapViewer.inputManager.isKeyDown("KeyB")) {
            this.mapViewer.debugText = `Opaque Npc Pass: ${opaqueNpcPassTime.toFixed(2)}ms`;
        }
        if (this.mapViewer.inputManager.isKeyDown("KeyN")) {
            this.mapViewer.debugText = `Transparent Pass: ${transparentPassTime.toFixed(2)}ms`;
        }
        if (this.mapViewer.inputManager.isKeyDown("KeyM")) {
            this.mapViewer.debugText = `Transparent Npc Pass: ${transparentNpcPassTime.toFixed(
                2,
            )}ms`;
        }

        if (showDebugTimer && this.timer.ready()) {
            this.mapViewer.debugText = `Frame Time GL: ${this.timer.gpuTime.toFixed(
                2,
            )}ms\n JS: ${this.timer.cpuTime.toFixed(2)}ms`;
        }
    }

    // Back in the single view: its overlay canvas returns and the entity renderer (with every baked
    // model) carries on with the pane that stayed.
    private leaveMulti(): void {
        const multi = this.liveRendererMulti;
        this.liveRendererMulti = undefined;
        this.app?.disable(PicoGL.SCISSOR_TEST);
        if (this.app) {
            this.app.viewport(0, 0, this.app.width, this.app.height);
        }
        this.liveOverlay.canvas.style.display = "";
        const live = this.mapViewer.live;
        if (this.liveRenderer && live && multi && !multi.stopped) {
            this.liveRenderer.world = live.world;
            this.liveRendererController = live;
        } else {
            this.liveRenderer?.delete();
            this.liveRenderer = undefined;
            this.liveRendererController = undefined;
        }
    }

    // Multi-view: every pane is drawn into its own viewport of the one framebuffer, with its own
    // camera, floor limit and live world, sharing the loaded map squares, the zone state, the
    // textures and the baked entity models.
    // A layout change of the panes is drawn at the display's rate, whatever the frame limit.
    override needsEveryFrame(): boolean {
        return !!this.mapViewer.multi?.wantsFrames();
    }

    renderMulti(time: number, deltaTime: number, resized: boolean): void {
        const multi = this.mapViewer.multi!;
        const frameCount = this.stats.frameCount;
        const timeSec = time / 1000;

        const tick = Math.floor(timeSec / 0.6);
        const ticksElapsed = Math.min(tick - this.lastTick, 1);
        if (ticksElapsed > 0) {
            this.lastTick = tick;
        }
        const clientTick = Math.floor(timeSec / 0.02);
        const clientTicksElapsed = Math.min(clientTick - this.lastClientTick, 50);
        if (clientTicksElapsed > 0) {
            this.lastClientTick = clientTick;
        }

        if (this.needsFramebufferUpdate) {
            this.initFramebuffer();
        }
        if (
            !this.mainProgram ||
            !this.mainAlphaProgram ||
            !this.npcProgram ||
            !this.entityProgram ||
            !this.sceneUniformBuffer ||
            !this.framebuffer ||
            !this.textureFramebuffer ||
            !this.frameDrawCall ||
            !this.interactFramebuffer ||
            !this.textureArray ||
            !this.textureMaterials
        ) {
            return;
        }
        if (resized || this.needsFramebufferResize) {
            this.framebuffer.resize();
            this.textureFramebuffer.resize();
            this.interactFramebuffer.resize();
            this.resolutionUni[0] = this.app.width;
            this.resolutionUni[1] = this.app.height;
            this.needsFramebufferResize = false;
        }

        // Pane frames and overlays live in the overlay container, above the GL canvas.
        const container = this.liveOverlay.canvas.parentElement;
        if (container) {
            this.liveOverlay.canvas.style.display = "none";
            multi.attach(this.canvas, container);
        }
        const cssWidth = this.canvas.clientWidth;
        const cssHeight = this.canvas.clientHeight;
        if (cssWidth <= 0 || cssHeight <= 0 || this.app.width <= 0 || this.app.height <= 0) {
            return;
        }
        multi.layout(cssWidth, cssHeight, time);
        // Closed panes are drawn until they have faded out.
        const panes = multi.drawList;
        const paneCount = panes.length;
        const scaleX = this.app.width / cssWidth;
        const scaleY = this.app.height / cssHeight;

        const inputManager = this.mapViewer.inputManager;
        this.mapViewer.syncActivePane();
        const active = multi.panes[multi.active];

        if (multi.embedded) {
            // The embedding page owns the panes: a click reports the pane (MultiView) and nothing
            // moves a camera, opens a menu or stops a follow.
            inputManager.takeWheelDelta();
            this.mapViewer.menuX = -1;
            this.mapViewer.menuY = -1;
            if (this.hoveredMapIds.size > 0) {
                this.hoveredMapIds.clear();
            }
        } else {
            // Input drives the selected pane, the same way it drives the single view.
            const camera = active.camera;
            const cameraX = camera.pos[0];
            const cameraY = camera.pos[1];
            const cameraZ = camera.pos[2];
            inputManager.guardTouchPan = active.live.isFollowing();
            this.handleInput(deltaTime);
            const wheelDelta = inputManager.takeWheelDelta();
            if (active.live.isFollowing()) {
                if (
                    camera.pos[0] !== cameraX ||
                    camera.pos[1] !== cameraY ||
                    camera.pos[2] !== cameraZ
                ) {
                    active.live.unfollow(true);
                } else {
                    active.live.zoom(wheelDelta);
                }
            } else {
                this.handleWheelInput(wheelDelta);
            }
        }

        // One entity renderer draws every pane's world in turn. It is kept from the single view
        // when that view became a pane, so no model is baked twice.
        if (this.liveRenderer && this.liveRendererMulti !== multi) {
            if (!multi.panes.some((p) => p.live === this.liveRendererController)) {
                this.liveRenderer.delete();
                this.liveRenderer = undefined;
            }
        }
        this.liveRendererMulti = multi;
        if (!this.liveRenderer) {
            this.liveRenderer = new LiveEntityRenderer(
                this.app,
                this.entityProgram,
                this.sceneUniformBuffer,
                this.mapViewer.workerPool,
                this.mapViewer.seqTypeLoader,
                this.mapManager,
                active.live.world,
            );
        }
        const liveRenderer = this.liveRenderer;
        this.liveRendererController = active.live;

        this.mapManager.cacheBudget = SQUARE_CACHE;
        const renderDistance = this.mapViewer.multiRenderDistance;
        const fogDepth = Math.max(this.fogDepth, renderDistance / 8);
        const cameras = this.multiCameras;
        const targets = this.multiTargets;
        cameras.length = 0;
        targets.length = 0;
        let hasUnreadyPane = false;
        for (let i = 0; i < paneCount; i++) {
            const pane = panes[i];
            const live = pane.live;
            const viewport = viewportRect(pane.rect, cssHeight, scaleX, scaleY, pane.viewport);
            live.maps = this.mapManager;
            live.canvas = undefined;
            live.update(
                clientTicksElapsed,
                pane.camera,
                renderDistance,
                this.getLiveGroundY,
                this.getTileGroundY,
            );
            // Each pane hides the floors above its own player. While that floor is unknown (the
            // player is still being found) the pane keeps the last one.
            let level = this.manualMaxLevel;
            if ((this.followLevel || multi.embedded) && live.isFollowing()) {
                level = live.getFollowedLevel() ?? pane.level ?? this.manualMaxLevel;
            }
            pane.level = level;
            // The projection follows the pane's rectangle while it moves.
            pane.camera.update(viewport.w, viewport.h);
            if (live.hasPlacedTarget() && pane.rect.w > 0 && pane.rect.h > 0) {
                cameras.push(pane.camera);
                targets.push(
                    live.getTargetTile() ?? [pane.camera.getPosX(), pane.camera.getPosZ()],
                );
            } else {
                hasUnreadyPane = true;
            }
        }
        this.updateWorldState();

        this.mapManager.updateMulti(
            cameras,
            frameCount,
            renderDistance,
            this.mapViewer.unloadDistance,
            targets,
        );

        const currInteractions = this.interactions[frameCount % this.interactions.length];
        if (!multi.embedded) {
            // Hover menus and clicks resolve against the selected pane.
            if (!inputManager.isPointerLock()) {
                this.checkInteractions(currInteractions);
            } else if (this.hoveredMapIds.size > 0) {
                this.hoveredMapIds.clear();
            }
        }

        if (this.cullBackFace) {
            this.app.enable(PicoGL.CULL_FACE);
        } else {
            this.app.disable(PicoGL.CULL_FACE);
        }
        this.app.enable(PicoGL.DEPTH_TEST);
        this.app.depthMask(true);
        this.app.drawFramebuffer(this.framebuffer);
        this.app.viewport(0, 0, this.app.width, this.app.height);
        this.app.clearColor(0.0, 0.0, 0.0, 1.0);
        this.app.clear();
        // The gaps between panes.
        this.gl.clearBufferfv(PicoGL.COLOR, 0, this.mapViewer.multiGapColor);

        // With a feed the squares carry no cache npcs, so this texture stays empty.
        this.npcRenderCount = 0;
        const npcDataTextureIndex = this.updateNpcDataTexture();
        const npcDataTexture = this.npcDataTextureBuffer[npcDataTextureIndex];

        this.app.enable(PicoGL.SCISSOR_TEST);
        const multiPaintDistance = paneCount > 4 ? 32 : 48;
        const multiPaintFaces =
            paneCount > 1
                ? Math.max(24 * 1024, Math.floor((192 * 1024) / Math.min(paneCount, 6)))
                : 192 * 1024;
        liveRenderer.beginPaintedFrame();
        let animTicked = false;
        try {
            for (let i = 0; i < paneCount; i++) {
                const pane = panes[i];
                if (pane.rect.w <= 0 || pane.rect.h <= 0) {
                    continue;
                }
                const viewport = pane.viewport;
                this.app.viewport(viewport.x, viewport.y, viewport.w, viewport.h);
                this.app.scissor(viewport.x, viewport.y, viewport.w, viewport.h);
                this.gl.clearBufferfv(PicoGL.DEPTH, 0, FAR_DEPTH);

                if (!pane.live.hasPlacedTarget()) {
                    this.gl.clearBufferfv(PicoGL.COLOR, 0, this.mapViewer.multiGapColor);
                    pane.farLabels.length = 0;
                    hasUnreadyPane = true;
                    continue;
                }

                const paneCamera = pane.camera;
                const paneLevel = pane.level ?? this.manualMaxLevel;
                // The passes read the camera from the viewer (level of detail by distance).
                this.mapViewer.camera = paneCamera;
                this.cameraPosUni[0] = paneCamera.getPosX();
                this.cameraPosUni[1] = paneCamera.getPosZ();
                this.sceneUniformBuffer
                    .set(0, paneCamera.viewProjMatrix as Float32Array)
                    .set(1, paneCamera.viewMatrix as Float32Array)
                    .set(2, paneCamera.projectionMatrix as Float32Array)
                    .set(3, this.skyColor as Float32Array)
                    .set(4, this.cameraPosUni as Float32Array)
                    .set(5, renderDistance as any)
                    .set(6, fogDepth as any)
                    .set(7, timeSec as any)
                    .set(8, this.brightness as any)
                    .set(9, this.colorBanding as any)
                    .set(10, this.mapViewer.isNewTextureAnim as any)
                    .set(11, paneLevel as any)
                    .update();

                this.mapManager.updateVisible(paneCamera, frameCount, renderDistance);
                if (this.mapManager.blankOnScreen > 0) {
                    hasUnreadyPane = true;
                }
                if (this.mapManager.visibleMapCount === 0 && this.mapManager.blankOnScreen > 0) {
                    this.gl.clearBufferfv(PicoGL.COLOR, 0, this.mapViewer.multiGapColor);
                    pane.farLabels.length = 0;
                    continue;
                }

                this.gl.clearBufferfv(PicoGL.COLOR, 0, this.skyColor);
                const runTicks = !animTicked ? ticksElapsed : 0;
                const runClientTicks = !animTicked ? clientTicksElapsed : 0;
                animTicked = true;
                this.tickPass(timeSec, runTicks, runClientTicks);

                liveRenderer.world = pane.live.world;
                liveRenderer.showPlayers = pane.live.options.showPlayers;
                liveRenderer.showNpcs = pane.live.options.showNpcs;
                liveRenderer.prepare(paneLevel, paneCamera, renderDistance, {
                    maxDistance: multiPaintDistance,
                    maxFaces: multiPaintFaces,
                    append: true,
                });
                // Copies, not references: the next pane's prepare() rewrites the renderer's label objects, and the
                // overlays are drawn after every pane is prepared.
                const paneLabels = pane.farLabels;
                const pool = pane.farLabelCopies;
                paneLabels.length = 0;
                for (let f = 0; f < liveRenderer.farLabels.length; f++) {
                    const from = liveRenderer.farLabels[f];
                    let label = pool[f];
                    if (!label) {
                        label = { ...from };
                        pool.push(label);
                    } else {
                        label.name = from.name;
                        label.x = from.x;
                        label.z = from.z;
                        label.groundY = from.groundY;
                        label.height = from.height;
                    }
                    paneLabels.push(label);
                }

                this.app.disable(PicoGL.BLEND);
                this.renderOpaquePass();
                this.renderOpaqueNpcPass(npcDataTextureIndex, npcDataTexture);
                liveRenderer.render(
                    false,
                    this.textureArray,
                    this.textureMaterials,
                    this.drawBound,
                );
                this.app.enable(PicoGL.BLEND);
                liveRenderer.renderPainted(
                    this.textureArray,
                    this.textureMaterials,
                    this.drawBound,
                );
                this.renderTransparentPass();
                this.renderTransparentNpcPass(npcDataTextureIndex, npcDataTexture);
                liveRenderer.render(true, this.textureArray, this.textureMaterials, this.drawBound);
            }
        } finally {
            this.app.disable(PicoGL.SCISSOR_TEST);
            this.app.viewport(0, 0, this.app.width, this.app.height);
            this.mapViewer.camera = active.camera;
            liveRenderer.world = active.live.world;
        }

        const status = multi.updateStatus(
            this.getLiveGroundY,
            false,
            this.canShowMultiPane,
            this.canShowMultiTile,
        );
        if (status) {
            postMultiStatus(status);
        }

        // Can't sample from renderbuffer so blit to a texture for sampling.
        this.app.readFramebuffer(this.framebuffer);
        this.app.drawFramebuffer(this.textureFramebuffer);
        this.gl.readBuffer(PicoGL.COLOR_ATTACHMENT0);
        this.app.blitFramebuffer(PicoGL.COLOR_BUFFER_BIT);

        if (!multi.embedded && !inputManager.isPointerLock()) {
            const mouseX = inputManager.mouseX;
            const mouseY = inputManager.mouseY;
            if (mouseX !== -1 && mouseY !== -1) {
                if (this.msaaEnabled) {
                    this.app.drawFramebuffer(this.interactFramebuffer);
                    this.gl.readBuffer(PicoGL.COLOR_ATTACHMENT1);
                    this.app.blitFramebuffer(PicoGL.COLOR_BUFFER_BIT);
                    this.app.readFramebuffer(this.interactFramebuffer);
                    this.gl.readBuffer(PicoGL.COLOR_ATTACHMENT0);
                } else {
                    this.gl.readBuffer(PicoGL.COLOR_ATTACHMENT1);
                }
                currInteractions.read(
                    this.gl,
                    (mouseX * this.resolutionScale) | 0,
                    (mouseY * this.resolutionScale) | 0,
                );
            }
        }

        this.app.disable(PicoGL.DEPTH_TEST);
        this.app.depthMask(false);
        this.app.disable(PicoGL.BLEND);
        this.app.clearMask(PicoGL.COLOR_BUFFER_BIT | PicoGL.DEPTH_BUFFER_BIT);
        this.app.clearColor(0.0, 0.0, 0.0, 1.0);
        this.app.defaultDrawFramebuffer().clear();
        if (this.frameFxaaDrawCall && this.fxaaEnabled) {
            this.frameFxaaDrawCall.uniform("u_resolution", this.resolutionUni);
            this.frameFxaaDrawCall.texture("u_frame", this.textureFramebuffer.colorAttachments[0]);
            this.frameFxaaDrawCall.draw();
        } else {
            this.frameDrawCall.texture("u_frame", this.textureFramebuffer.colorAttachments[0]);
            this.frameDrawCall.draw();
        }

        // While panes move, each name overlay is its last picture, scaled with its frame.
        const compactOverlay = paneCount > 1;
        for (let i = 0; i < paneCount && !multi.animating; i++) {
            const pane = panes[i];
            pane.overlay.draw(
                pane.live,
                pane.camera,
                this.getLiveGroundY,
                pane.level ?? this.manualMaxLevel,
                renderDistance,
                fogDepth,
                pane.farLabels,
                this.overlayExtra,
                pane.box.w || pane.rect.w,
                pane.box.h || pane.rect.h,
                compactOverlay,
            );
        }
        if (this.pendingCaptures.length > 0 && window.parent !== window) {
            const overlays = this.multiOverlays;
            overlays.length = paneCount;
            for (let i = 0; i < paneCount; i++) {
                overlays[i] = panes[i].overlay.canvas;
            }
            this.flushCaptures(overlays);
            overlays.length = 0;
        }

        const uploadBudget = hasUnreadyPane ? MULTI_UPLOAD_BUDGET_MS : SQUARE_UPLOAD_BUDGET_MS;
        // Load new map squares: as many as fit in the upload budget, at least one per frame.
        for (const uploadStart = performance.now(); ;) {
            const mapData = this.mapsToLoad.shift();
            if (!mapData) {
                break;
            }
            if (this.isValidMapData(mapData)) {
                this.loadMap(
                    this.mainProgram,
                    this.mainAlphaProgram,
                    this.npcProgram,
                    this.textureArray,
                    this.textureMaterials,
                    this.sceneUniformBuffer,
                    mapData,
                    timeSec,
                );
            } else {
                this.mapManager.cancelWorker(mapData.mapX, mapData.mapY);
            }
            if (performance.now() - uploadStart > uploadBudget) {
                break;
            }
        }
    }

    drawBound = (drawCall: DrawCall, drawRanges: number[][]) => this.draw(drawCall, drawRanges);

    // Screenshot (an embedding page's gallery): {capture: {id}} asks for the next drawn frame with its overlay, as one JPEG
    // posted back as {viewerCapture: {id, url}} to the origin of the page that asked (url null when the frame cannot be
    // read). It runs right after the frame's draw calls (single view and multi-view), while the drawing buffer still
    // holds the frame. Each overlay canvas (the single view's, or one per pane) is drawn at its place over the GL canvas.
    pendingCaptures: { id: string; origin: string }[] = [];
    override requestCapture(id: string, origin: string): void {
        if (this.pendingCaptures.length < 4) this.pendingCaptures.push({ id, origin });
    }
    private flushCaptures(overlays: HTMLCanvasElement[]): void {
        if (this.pendingCaptures.length === 0 || window.parent === window) return;
        const asks = this.pendingCaptures.splice(0);
        let url: string | null = null;
        try {
            const out = document.createElement("canvas");
            out.width = this.canvas.width;
            out.height = this.canvas.height;
            const ctx = out.getContext("2d");
            if (ctx && out.width > 0 && out.height > 0) {
                ctx.drawImage(this.canvas, 0, 0);
                const base = this.canvas.getBoundingClientRect();
                const sx = base.width > 0 ? out.width / base.width : 1;
                const sy = base.height > 0 ? out.height / base.height : 1;
                for (const overlay of overlays) {
                    if (
                        overlay.width === 0 ||
                        !overlay.isConnected ||
                        overlay.style.display === "none"
                    )
                        continue;
                    const r = overlay.getBoundingClientRect();
                    if (r.width > 0 && r.height > 0)
                        ctx.drawImage(
                            overlay,
                            (r.left - base.left) * sx,
                            (r.top - base.top) * sy,
                            r.width * sx,
                            r.height * sy,
                        );
                }
                url = out.toDataURL("image/jpeg", 0.85);
            }
        } catch {
            url = null;
        }
        for (const { id, origin } of asks)
            window.parent.postMessage({ viewerCapture: { id, url } }, origin);
    }

    // The markers layer (LiveOverlay.drawMarkers): the ground height at a fine position on a level, and an item's name.
    overlayExtra: OverlayExtra = {
        groundAt: (fineX: number, fineZ: number, level: number) =>
            this.liveRenderer?.getGroundHeight(level, fineX, fineZ)?.y,
        objName: (id: number) => {
            try {
                const name = this.mapViewer.objTypeLoader.load(id)?.name;
                return name && name !== "null" ? name : undefined;
            } catch {
                return undefined;
            }
        },
        groundVersion: () => this.mapManager.squareVersion,
    };

    private readonly tileGround: GroundHeight = { y: 0, plane: 0 };

    getLiveGroundY = (e: LiveEntity): number | undefined => {
        return this.liveRenderer?.getGroundHeight(e.level, e.x, e.z)?.y;
    };

    override getTileGroundY = (level: number, fineX: number, fineZ: number): number | undefined => {
        return getGroundHeight(this.mapManager, level, fineX, fineZ, this.tileGround)?.y;
    };

    private canShowMultiPane = (e: LiveEntity): boolean => {
        return this.mapManager.canRenderAt(e.x >> 7, e.z >> 7);
    };

    private canShowMultiTile = (tileX: number, tileZ: number, level: number): boolean => {
        return (
            this.mapManager.canRenderAt(tileX, tileZ) &&
            this.getTileGroundY(level, tileX * 128 + 64, tileZ * 128 + 64) !== undefined
        );
    };

    // Steps the live world and keeps the entity renderer bound to the current controller.
    updateLive(clientTicksElapsed: number): LiveController | undefined {
        const live = this.mapViewer.live;
        if (this.liveRendererController !== live) {
            this.liveRenderer?.delete();
            this.liveRenderer = undefined;
            this.liveRendererController = live;
        }
        if (!live) {
            return undefined;
        }
        if (!this.liveRenderer && this.entityProgram && this.sceneUniformBuffer) {
            this.liveRenderer = new LiveEntityRenderer(
                this.app,
                this.entityProgram,
                this.sceneUniformBuffer,
                this.mapViewer.workerPool,
                this.mapViewer.seqTypeLoader,
                this.mapManager,
                live.world,
            );
        }
        this.mapManager.cacheBudget = SQUARE_CACHE;
        live.maps = this.mapManager;
        this.warmStep(live);
        live.canvas = this.canvas;
        live.update(
            clientTicksElapsed,
            this.mapViewer.camera,
            this.mapViewer.renderDistance,
            this.getLiveGroundY,
            this.getTileGroundY,
        );
        return live;
    }

    // Once per frame: steps the zone state and hands it to the entity renderer.
    updateWorldState(): void {
        if (!this.worldStateMaps) {
            this.worldStateMaps = new WorldStateMaps(this.gl, () => this.worldStateManagers);
        }
        const managers = this.worldStateManagers;
        managers.length = 0;
        managers.push(this.mapManager);
        this.worldStateMaps.update(
            this.mapViewer.worldState,
            this.liveRenderer,
            this.mapViewer.locTypeLoader,
            this.mapViewer.objTypeLoader,
        );
    }

    tickPass(time: number, ticksElapsed: number, clientTicksElapsed: number): void {
        const cycle = time / 0.02;

        const seqFrameLoader = this.mapViewer.seqFrameLoader;
        const seqTypeLoader = this.mapViewer.seqTypeLoader;

        const pathfinder = this.mapViewer.pathfinder;

        this.npcRenderCount = 0;
        for (let i = 0; i < this.mapManager.visibleMapCount; i++) {
            const map = this.mapManager.visibleMaps[i];

            for (const loc of map.locsAnimated) {
                loc.update(seqFrameLoader, cycle);
            }

            for (let t = 0; t < ticksElapsed; t++) {
                for (const npc of map.npcs) {
                    npc.updateServerMovement(pathfinder, map.borderSize, map.collisionMaps);
                }
            }

            for (let t = 0; t < clientTicksElapsed; t++) {
                for (const npc of map.npcs) {
                    npc.updateMovement(seqTypeLoader, seqFrameLoader);
                }
            }

            this.addNpcRenderData(map);
        }
    }

    addNpcRenderData(map: WebGLMapSquare) {
        const npcs = map.npcs;

        if (npcs.length === 0) {
            return;
        }

        const frameCount = this.stats.frameCount;

        map.npcDataTextureOffsets[frameCount % map.npcDataTextureOffsets.length] =
            this.npcRenderCount;

        const newCount = this.npcRenderCount + npcs.length;

        if (this.npcRenderData.length / 4 < newCount) {
            const newData = new Uint16Array(Math.ceil((newCount * 2) / 16) * 16 * 4);
            newData.set(this.npcRenderData);
            this.npcRenderData = newData;
        }

        for (const npc of npcs) {
            let offset = this.npcRenderCount * 4;

            const tileX = npc.x >> 7;
            const tileY = npc.y >> 7;

            let renderPlane = npc.level;
            if (renderPlane < 3 && (map.getTileRenderFlag(1, tileX, tileY) & 0x2) === 2) {
                renderPlane++;
            }

            this.npcRenderData[offset++] = npc.x;
            this.npcRenderData[offset++] = npc.y;
            this.npcRenderData[offset++] = (npc.rotation << 2) | renderPlane;
            this.npcRenderData[offset++] = npc.npcType.id;

            this.npcRenderCount++;
        }
    }

    updateNpcDataTexture() {
        // When static NPCs are disabled (live feed mode), reuse one constant 1x16 empty texture
        // instead of allocating and deleting a WebGL texture every single frame.
        if (!this.loadNpcs && this.npcDataTextureBuffer[0]) {
            return 0;
        }
        const rows = Math.max(Math.ceil(this.npcRenderCount / 16), 1);
        const frameCount = this.stats.frameCount;
        const newNpcDataTextureIndex = frameCount % this.npcDataTextureBuffer.length;
        const npcDataTextureIndex = (frameCount + 1) % this.npcDataTextureBuffer.length;
        const existing = this.npcDataTextureBuffer[newNpcDataTextureIndex];
        if (existing && existing.height === rows && this.npcRenderData.length >= rows * 16 * 4) {
            existing.data(this.npcRenderData.subarray(0, rows * 16 * 4));
        } else {
            existing?.delete();
            this.npcDataTextureBuffer[newNpcDataTextureIndex] = this.app.createTexture2D(
                this.npcRenderData,
                16,
                rows,
                {
                    internalFormat: PicoGL.RGBA16UI,
                    minFilter: PicoGL.NEAREST,
                    magFilter: PicoGL.NEAREST,
                },
            );
        }

        return npcDataTextureIndex;
    }

    draw(drawCall: DrawCall, drawRanges: number[][]) {
        if (this.hasMultiDraw) {
            drawCall.draw();
        } else {
            for (let i = 0; i < drawRanges.length; i++) {
                drawCall.uniform("u_drawId", i);
                drawCall.drawRanges(drawRanges[i]);
                drawCall.draw();
            }
        }
    }

    renderOpaquePass(): void {
        const camera = this.mapViewer.camera;
        const cameraMapX = camera.getMapX();
        const cameraMapY = camera.getMapY();

        for (let i = 0; i < this.mapManager.visibleMapCount; i++) {
            const map = this.mapManager.visibleMaps[i];
            const dist = map.getMapDistance(cameraMapX, cameraMapY);

            const isInteract = this.hoveredMapIds.has(map.id);
            const isLod = dist >= this.mapViewer.lodDistance;

            const { drawCall, drawRanges } = map.getDrawCall(false, isInteract, isLod);

            for (const loc of map.locsAnimated) {
                const frameId = loc.frame;
                const frame = loc.anim.frames[frameId | 0];

                const index = loc.getDrawRangeIndex(false, isInteract, isLod);
                if (index !== -1) {
                    drawCall.offsets[index] = frame[0];
                    (drawCall as any).numElements[index] = frame[1];

                    drawRanges[index] = frame;
                }
            }

            this.draw(drawCall, drawRanges);
        }
    }

    renderOpaqueNpcPass(npcDataTextureIndex: number, npcDataTexture: Texture | undefined): void {
        if (!npcDataTexture || !this.loadNpcs) {
            return;
        }

        for (let i = 0; i < this.mapManager.visibleMapCount; i++) {
            const map = this.mapManager.visibleMaps[i];
            const npcs = map.npcs;

            if (npcs.length === 0) {
                continue;
            }

            const dataOffset = map.npcDataTextureOffsets[npcDataTextureIndex];
            if (dataOffset === -1) {
                continue;
            }

            const { drawCall, drawRanges } = map.drawCallNpc;

            drawCall.uniform("u_npcDataOffset", dataOffset);
            drawCall.texture("u_npcDataTexture", npcDataTexture);

            for (let i = 0; i < npcs.length; i++) {
                const npc = npcs[i];
                const anim = npc.getAnimationFrames();

                const frameId = npc.movementFrame;
                const frame = anim.frames[frameId];

                (drawCall as any).offsets[i] = frame[0];
                (drawCall as any).numElements[i] = frame[1];

                drawRanges[i] = frame;
            }

            this.draw(drawCall, drawRanges);
        }
    }

    renderTransparentPass(): void {
        const camera = this.mapViewer.camera;
        const cameraMapX = camera.getMapX();
        const cameraMapY = camera.getMapY();

        for (let i = this.mapManager.visibleMapCount - 1; i >= 0; i--) {
            const map = this.mapManager.visibleMaps[i];
            const dist = map.getMapDistance(cameraMapX, cameraMapY);

            const isInteract = this.hoveredMapIds.has(map.id);
            const isLod = dist >= this.mapViewer.lodDistance;

            const { drawCall, drawRanges } = map.getDrawCall(true, isInteract, isLod);

            for (const loc of map.locsAnimated) {
                if (loc.anim.framesAlpha) {
                    const frameId = loc.frame;
                    const frame = loc.anim.framesAlpha[frameId | 0];

                    const index = loc.getDrawRangeIndex(true, isInteract, isLod);
                    if (index !== -1) {
                        drawCall.offsets[index] = frame[0];
                        (drawCall as any).numElements[index] = frame[1];

                        drawRanges[index] = frame;
                    }
                }
            }

            this.draw(drawCall, drawRanges);
        }
    }

    renderTransparentNpcPass(
        npcDataTextureIndex: number,
        npcDataTexture: Texture | undefined,
    ): void {
        if (!npcDataTexture || !this.loadNpcs) {
            return;
        }

        for (let i = this.mapManager.visibleMapCount - 1; i >= 0; i--) {
            const map = this.mapManager.visibleMaps[i];
            const npcs = map.npcs;

            if (npcs.length === 0) {
                continue;
            }

            const dataOffset = map.npcDataTextureOffsets[npcDataTextureIndex];
            if (dataOffset === -1) {
                continue;
            }

            const { drawCall, drawRanges } = map.drawCallNpc;

            drawCall.uniform("u_npcDataOffset", dataOffset);
            drawCall.texture("u_npcDataTexture", npcDataTexture);

            for (let i = 0; i < npcs.length; i++) {
                const npc = npcs[i];
                const anim = npc.getAnimationFrames();

                const frameId = npc.movementFrame;
                let frame: DrawRange = NULL_DRAW_RANGE;
                if (anim.framesAlpha) {
                    frame = anim.framesAlpha[frameId];
                }

                (drawCall as any).offsets[i] = frame[0];
                (drawCall as any).numElements[i] = frame[1];

                drawRanges[i] = frame;
            }

            this.draw(drawCall, drawRanges);
        }
    }

    // "View": open a new multi-view pane that follows this player (splits the single view). An
    // embedding page owns the panes, so it gets no such entry.
    addViewMenuEntry(
        menuEntries: OsrsMenuEntry[],
        id: number,
        name: string,
        combatLevel: number,
    ): void {
        if (EMBED || !this.mapViewer.canAddPane()) {
            return;
        }
        menuEntries.push({
            option: "View",
            targetId: id,
            targetType: MenuTargetType.PLAYER,
            targetName: name,
            targetLevel: combatLevel,
            onClick: () => {
                this.mapViewer.closeMenu();
                this.mapViewer.addPane(name);
            },
        });
    }

    checkInteractions(interactions: Interactions): void {
        const interactReady = interactions.check(
            this.gl,
            this.hoveredMapIds,
            this.closestInteractIndices,
        );
        if (interactReady) {
            this.interactBuffer = interactions.interactBuffer;
        }

        if (!this.interactBuffer) {
            return;
        }

        const frameCount = this.stats.frameCount;

        const inputManager = this.mapViewer.inputManager;
        const isMouseDown = inputManager.dragX !== -1 || inputManager.dragY !== -1;
        const picked = inputManager.pickX !== -1 && inputManager.pickY !== -1;

        if (!interactReady && !picked) {
            return;
        }

        const menuCooldown = isTouchDevice ? 50 : 10;

        if (
            inputManager.mouseX === -1 ||
            inputManager.mouseY === -1 ||
            frameCount - this.mapViewer.menuOpenedFrame < menuCooldown
        ) {
            return;
        }

        // Don't auto close menu on touch devices
        if (this.mapViewer.menuOpen && !picked && !isMouseDown && isTouchDevice) {
            return;
        }

        if (!picked && !this.mapViewer.tooltips) {
            this.mapViewer.closeMenu();
            return;
        }

        const menuEntries: OsrsMenuEntry[] = [];
        const examineEntries: OsrsMenuEntry[] = [];

        const locIds = new Set<number>();
        const objIds = new Set<number>();
        const npcIds = new Set<number>();
        const liveIds = new Set<string>();
        const live = this.mapViewer.live;

        for (let i = 0; i < INTERACTION_RADIUS + 1; i++) {
            const indices = this.closestInteractIndices.get(i);
            if (!indices) {
                continue;
            }
            for (const index of indices) {
                const interactId = this.interactBuffer[index];
                const interactType = this.interactBuffer[index + 2];
                if (interactType === InteractType.LOC) {
                    const locType = this.mapViewer.locTypeLoader.load(interactId);
                    if (locType.name === "null") {
                        continue;
                    }
                    if (locIds.has(interactId)) {
                        continue;
                    }
                    locIds.add(interactId);

                    for (const option of locType.actions) {
                        if (!option) {
                            continue;
                        }
                        menuEntries.push({
                            option,
                            targetId: locType.id,
                            targetType: MenuTargetType.LOC,
                            targetName: locType.name,
                            targetLevel: -1,
                            onClick: this.mapViewer.closeMenu,
                        });
                    }

                    examineEntries.push({
                        option: "Examine",
                        targetId: locType.id,
                        targetType: MenuTargetType.LOC,
                        targetName: locType.name,
                        targetLevel: -1,
                        onClick: this.mapViewer.onExamine,
                    });
                } else if (interactType === InteractType.OBJ) {
                    const objType = this.mapViewer.objTypeLoader.load(interactId);
                    if (objType.name === "null") {
                        continue;
                    }
                    if (objIds.has(interactId)) {
                        continue;
                    }
                    objIds.add(interactId);

                    for (const option of objType.groundActions) {
                        if (!option) {
                            continue;
                        }
                        menuEntries.push({
                            option,
                            targetId: objType.id,
                            targetType: MenuTargetType.OBJ,
                            targetName: objType.name,
                            targetLevel: -1,
                            onClick: this.mapViewer.closeMenu,
                        });
                    }

                    examineEntries.push({
                        option: "Examine",
                        targetId: objType.id,
                        targetType: MenuTargetType.OBJ,
                        targetName: objType.name,
                        targetLevel: -1,
                        onClick: this.mapViewer.onExamine,
                    });
                } else if (
                    live &&
                    (interactType === InteractType.LIVE_PLAYER ||
                        interactType === InteractType.LIVE_NPC)
                ) {
                    const isPlayer = interactType === InteractType.LIVE_PLAYER;
                    const key = (isPlayer ? "p" : "n") + interactId;
                    if (liveIds.has(key)) {
                        continue;
                    }
                    liveIds.add(key);

                    if (isPlayer) {
                        const player = live.world.players.get(interactId);
                        if (!player) {
                            // Outside the streamed area, drawn from the roster: fly there.
                            const far = live.world.far.players.get(interactId);
                            if (far) {
                                menuEntries.push({
                                    option: "Follow",
                                    targetId: far.slot,
                                    targetType: MenuTargetType.PLAYER,
                                    targetName: far.name,
                                    targetLevel: far.combatLevel,
                                    onClick: () => {
                                        live.goToPlayer(far.name, this.mapViewer.camera);
                                        this.mapViewer.closeMenu();
                                    },
                                });
                                this.addViewMenuEntry(
                                    menuEntries,
                                    far.slot,
                                    far.name,
                                    far.combatLevel,
                                );
                            }
                            continue;
                        }
                        menuEntries.push({
                            option: "Follow",
                            targetId: player.id,
                            targetType: MenuTargetType.PLAYER,
                            targetName: player.name,
                            targetLevel: player.combatLevel,
                            onClick: () => {
                                live.follow(player);
                                this.mapViewer.closeMenu();
                            },
                        });
                        this.addViewMenuEntry(
                            menuEntries,
                            player.id,
                            player.name,
                            player.combatLevel,
                        );
                        continue;
                    }

                    const npc = live.world.npcs.get(interactId);
                    if (!npc?.visibleType || npc.visibleType.name === "null") {
                        continue;
                    }
                    const npcType = npc.visibleType;
                    for (const option of npcType.actions) {
                        if (!option) {
                            continue;
                        }
                        menuEntries.push({
                            option,
                            targetId: npcType.id,
                            targetType: MenuTargetType.NPC,
                            targetName: npcType.name,
                            targetLevel: npcType.combatLevel,
                            onClick: this.mapViewer.closeMenu,
                        });
                    }
                    examineEntries.push({
                        option: "Examine",
                        targetId: npcType.id,
                        targetType: MenuTargetType.NPC,
                        targetName: npcType.name,
                        targetLevel: npcType.combatLevel,
                        onClick: this.mapViewer.onExamine,
                    });
                } else if (interactType === InteractType.NPC) {
                    let npcType = this.mapViewer.npcTypeLoader.load(interactId);
                    if (npcType.transforms) {
                        const transformed = npcType.transform(
                            this.mapViewer.varManager,
                            this.mapViewer.npcTypeLoader,
                        );
                        if (!transformed) {
                            continue;
                        }
                        npcType = transformed;
                    }
                    if (npcType.name === "null") {
                        continue;
                    }
                    if (npcIds.has(interactId)) {
                        continue;
                    }
                    npcIds.add(interactId);

                    for (const option of npcType.actions) {
                        if (!option) {
                            continue;
                        }
                        menuEntries.push({
                            option,
                            targetId: npcType.id,
                            targetType: MenuTargetType.NPC,
                            targetName: npcType.name,
                            targetLevel: npcType.combatLevel,
                            onClick: this.mapViewer.closeMenu,
                        });
                    }

                    examineEntries.push({
                        option: "Examine",
                        targetId: npcType.id,
                        targetType: MenuTargetType.NPC,
                        targetName: npcType.name,
                        targetLevel: npcType.combatLevel,
                        onClick: this.mapViewer.onExamine,
                    });
                }
            }
        }

        menuEntries.push({
            option: "Walk here",
            targetId: -1,
            targetType: MenuTargetType.NONE,
            targetName: "",
            targetLevel: -1,
            onClick: this.mapViewer.closeMenu,
        });
        menuEntries.push(...examineEntries);
        menuEntries.push({
            option: "Cancel",
            targetId: -1,
            targetType: MenuTargetType.NONE,
            targetName: "",
            targetLevel: -1,
            onClick: this.mapViewer.closeMenu,
        });

        this.mapViewer.menuOpen = picked;
        if (picked) {
            this.mapViewer.menuOpenedFrame = frameCount;
        }
        this.mapViewer.menuX = inputManager.mouseX;
        this.mapViewer.menuY = inputManager.mouseY;
        this.mapViewer.menuEntries = menuEntries;
    }

    override async cleanUp(): Promise<void> {
        super.cleanUp();
        this.liveRenderer?.delete();
        this.liveRenderer = undefined;
        this.liveRendererController = undefined;
        this.liveRendererMulti = undefined;
        this.liveOverlay.dispose();
        this.multiCameras.length = 0;
        this.multiTargets.length = 0;
        this.multiOverlays.length = 0;
        this.hoveredMapIds.clear();
        this.closestInteractIndices.clear();
        if (this.gl) {
            for (const interaction of this.interactions) {
                interaction.delete(this.gl);
            }
        }
        this.mapViewer.workerPool.resetLoader(this.dataLoader);

        this.quadArray?.delete();
        this.quadArray = undefined;

        this.quadPositions?.delete();
        this.quadPositions = undefined;

        // Uniforms
        this.sceneUniformBuffer?.delete();
        this.sceneUniformBuffer = undefined;

        // Framebuffers
        this.framebuffer?.delete();
        this.framebuffer = undefined;

        this.colorTarget?.delete();
        this.colorTarget = undefined;

        this.interactTarget?.delete();
        this.interactTarget = undefined;

        this.depthTarget?.delete();
        this.depthTarget = undefined;

        this.textureFramebuffer?.delete();
        this.textureFramebuffer = undefined;

        this.textureColorTarget?.delete();
        this.textureColorTarget = undefined;

        this.interactFramebuffer?.delete();
        this.interactFramebuffer = undefined;

        this.interactColorTarget?.delete();
        this.interactColorTarget = undefined;

        // Textures
        this.textureArray?.delete();
        this.textureArray = undefined;

        this.textureMaterials?.delete();
        this.textureMaterials = undefined;

        for (const texture of this.npcDataTextureBuffer) {
            texture?.delete();
        }

        this.clearMaps();

        if (this.shadersPromise) {
            for (const shader of await this.shadersPromise) {
                shader.delete();
            }
            this.shadersPromise = undefined;
        }
        if (process.env.NODE_ENV === "development") {
            console.log("Renderer cleaned up");
        }
    }
}
