// CRA's Jest, Workbox and TypeScript tooling still consume the callable Glob 7 API.
const modern = require("glob-modern");

function glob(pattern, options, callback) {
    if (typeof options === "function") {
        callback = options;
        options = {};
    }
    const files = modern.glob(pattern, options).then(matches => options?.nosort ? matches : matches.sort());
    if (!callback) return files;
    files.then(result => callback(null, result), callback);
}

function sync(pattern, options) {
    const matches = modern.globSync(pattern, options);
    return options?.nosort ? matches : matches.sort();
}

module.exports = Object.assign(glob, modern, { glob, sync });
