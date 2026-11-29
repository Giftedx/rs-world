import { TypeLoader } from "../../config/TypeLoader";
import { BasTypeLoader } from "../../config/bastype/BasTypeLoader";
import { FloorTypeLoader, OverlayFloorTypeLoader } from "../../config/floortype/FloorTypeLoader";
import { IdkType } from "../../config/idktype/IdkType";
import { LocTypeLoader } from "../../config/loctype/LocTypeLoader";
import { NpcTypeLoader } from "../../config/npctype/NpcTypeLoader";
import { ObjTypeLoader } from "../../config/objtype/ObjTypeLoader";
import { QuestTypeLoader } from "../../config/questtype/QuestTypeLoader";
import { SeqTypeLoader } from "../../config/seqtype/SeqTypeLoader";
import { SpotAnimType } from "../../config/spotanimtype/SpotAnimType";
import { VarBitTypeLoader } from "../../config/vartype/bit/VarBitTypeLoader";
import { MapFileIndex } from "../../map/MapFileIndex";
import { MapFileLoader } from "../../map/MapFileLoader";
import { ModelLoader } from "../../model/ModelLoader";
import { SeqFrameLoader } from "../../model/seq/SeqFrameLoader";
import { SkeletalSeqLoader } from "../../model/skeletal/SkeletalSeqLoader";
import { IndexedSprite } from "../../sprite/IndexedSprite";
import { TextureLoader } from "../../texture/TextureLoader";
import { CacheIndex } from "../CacheIndex";
import { CacheInfo } from "../CacheInfo";
import { CacheSystem } from "../CacheSystem";
import { detectCacheType } from "../CacheType";
import { DatCacheLoaderFactory } from "./DatCacheLoaderFactory";
import { LegacyCacheLoaderFactory } from "./LegacyCacheLoaderFactory";

// Guard dat2 loader (procedural textures + skeletal anims) with direct env check so Webpack tree-shakes it in rev-289 builds.
const Dat2CacheLoaderFactoryCtor:
    | (new (cacheInfo: CacheInfo, cacheType: "dat2", cacheSystem: CacheSystem) => CacheLoaderFactory)
    | undefined =
    process.env.REACT_APP_CACHE_REV === "289"
        ? undefined
        : (require("./Dat2CacheLoaderFactory").Dat2CacheLoaderFactory as new (
              cacheInfo: CacheInfo,
              cacheType: "dat2",
              cacheSystem: CacheSystem,
          ) => CacheLoaderFactory);

export interface CacheLoaderFactory {
    getUnderlayTypeLoader(): FloorTypeLoader;
    getOverlayTypeLoader(): OverlayFloorTypeLoader;

    getVarBitTypeLoader(): VarBitTypeLoader;

    getLocTypeLoader(): LocTypeLoader;
    getNpcTypeLoader(): NpcTypeLoader;
    getObjTypeLoader(): ObjTypeLoader;

    getSeqTypeLoader(): SeqTypeLoader;

    getBasTypeLoader(): BasTypeLoader;

    // Player bodies and spotanims, used by the live entity layer. Only implemented for caches
    // the live layer supports.
    getIdkTypeLoader?(): TypeLoader<IdkType>;
    getSpotAnimTypeLoader?(): TypeLoader<SpotAnimType>;
    getHitmarkSprites?(): IndexedSprite[];
    getHeadIconSprites?(): IndexedSprite[];

    getQuestTypeLoader(): QuestTypeLoader | undefined;

    getTextureLoader(): TextureLoader;

    getModelLoader(): ModelLoader;
    getSeqFrameLoader(): SeqFrameLoader;
    getSkeletalSeqLoader(): SkeletalSeqLoader | undefined;

    getMapFileLoader(): MapFileLoader;

    getMapScenes(): IndexedSprite[];
    getMapFunctions(): IndexedSprite[];
}

export function getCacheLoaderFactory(
    cacheInfo: CacheInfo,
    cacheSystem: CacheSystem,
): CacheLoaderFactory {
    const cacheType = detectCacheType(cacheInfo);
    switch (cacheType) {
        case "legacy":
            return new LegacyCacheLoaderFactory(cacheInfo, cacheSystem);
        case "dat":
            return new DatCacheLoaderFactory(cacheInfo, cacheType, cacheSystem);
        case "dat2":
            if (!Dat2CacheLoaderFactoryCtor) {
                throw new Error("dat2 caches are excluded in single-rev build");
            }
            return new Dat2CacheLoaderFactoryCtor(cacheInfo, cacheType, cacheSystem);
    }
    throw new Error("Not implemented");
}
