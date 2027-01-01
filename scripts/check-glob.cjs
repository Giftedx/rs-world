const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const { promisify } = require("node:util");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

async function check() {
    const glob = require("glob");
    const runtime = createRequire(require.resolve("glob"))("glob-modern/package.json");
    assert.equal(runtime.name, "glob");
    assert.ok(require("semver").gte(runtime.version, "15.0.14"));
    for (const dependency of [
        "@jest/reporters", "fork-ts-checker-webpack-plugin", "jest-config", "jest-runtime",
        "rimraf", "sucrase", "test-exclude", "workbox-build",
    ]) {
        assert.equal(createRequire(require.resolve(dependency))("glob"), glob, dependency);
    }

    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "viewer-maps-"));
    try {
        fs.writeFileSync(path.join(cwd, "map.js"), "");
        fs.writeFileSync(path.join(cwd, "ignore.js"), "");
        const options = { cwd, nodir: true, ignore: ["ignore.js"] };
        assert.deepEqual(glob.sync("*.js", options), ["map.js"]);
        assert.deepEqual(await promisify(glob)("*.js", options), ["map.js"]);
        assert.deepEqual(await glob("*.js", options), ["map.js"]);
        assert.ok(glob.hasMagic("*.js"));
        const TestExclude = require("test-exclude");
        const filter = new TestExclude({ cwd, exclude: ["ignore.js"], extension: [".js"] });
        assert.deepEqual(await filter.glob(), ["map.js"]);
        assert.deepEqual(filter.globSync(), ["map.js"]);
    } finally {
        for (const file of ["map.js", "ignore.js"]) fs.rmSync(path.join(cwd, file), { force: true });
        fs.rmdirSync(cwd);
    }
}

check().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
