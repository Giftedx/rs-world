import { RenderDataWorkerPool } from "./RenderDataWorkerPool";

// A stand-in for one worker thread with the rules of RenderDataWorker: a task that reads the cache throws
// "Worker not initialized" until the worker has had its initCache message, which takes a while here.
function fakeThread(log: string[], name: string) {
    let cache: unknown;
    const needCache = () => {
        if (!cache) {
            throw new Error("Worker not initialized");
        }
    };
    return {
        async initCache(c: unknown) {
            await new Promise((resolve) => setTimeout(resolve, 20));
            log.push(`${name} initCache`);
            cache = c;
        },
        async initDataLoader() {},
        async load(_loader: unknown, input: unknown) {
            needCache();
            log.push(`${name} load`);
            return input;
        },
        async loadEntityAnim() {
            needCache();
            return "anim";
        },
        async loadTexture() {
            needCache();
            return "texture";
        },
        async loadMapImage() {
            needCache();
            return "map image";
        },
        async setVars() {
            needCache();
            log.push(`${name} setVars`);
        },
        async loadCachedMapImages() {
            needCache();
            return new Map<number, string>();
        },
    };
}

// The threads Pool runs a task on a worker as soon as that worker has started: it does not know about initCache.
function fakePool(threads: ReturnType<typeof fakeThread>[]) {
    const workers = threads.map((t) => ({ init: Promise.resolve(t), runningTasks: [] }));
    let next = 0;
    const pool = {
        queue: (task: (w: any) => Promise<unknown>) =>
            workers[next++ % workers.length].init.then(task),
        terminate: async () => {},
    };
    return new RenderDataWorkerPool(pool as any, workers as any, workers.length);
}

const cache = { info: { name: "test" } } as any;
const loader = {} as any;

test("map squares queued at start wait for the cache and do not fail", async () => {
    const log: string[] = [];
    const pool = fakePool([fakeThread(log, "a"), fakeThread(log, "b")]);
    pool.initCache(cache, []);
    const squares = await Promise.all([
        pool.queueLoad(loader, [49, 53]),
        pool.queueLoad(loader, [49, 54]),
    ]);
    expect(squares).toEqual([
        [49, 53],
        [49, 54],
    ]);
    expect(log.indexOf("a load")).toBeGreaterThan(log.indexOf("a initCache"));
    expect(log.indexOf("b load")).toBeGreaterThan(log.indexOf("b initCache"));
});

test("initCache resolves after every worker has the cache", async () => {
    const log: string[] = [];
    const pool = fakePool([fakeThread(log, "a"), fakeThread(log, "b")]);
    await pool.initCache(cache, []);
    expect(log.sort()).toEqual(["a initCache", "b initCache"]);
});

test("every task that reads the cache waits for initCache", async () => {
    const log: string[] = [];
    const pool = fakePool([fakeThread(log, "a")]);
    pool.initCache(cache, []);
    const results = await Promise.all([
        pool.queueEntityAnim({} as any),
        pool.queueLoadTexture(1, 128, false, 0.7),
        pool.queueMapImage(49, 53, 0, true),
        pool.loadCachedMapImages(),
        pool.setVars(new Int32Array(1)),
    ]);
    expect(results.slice(0, 4)).toEqual(["anim", "texture", "map image", new Map()]);
    expect(log).toEqual(["a initCache", "a setVars"]);
});
