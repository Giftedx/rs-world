// html-webpack-plugin loads a CommonJS module and awaits minify. The maintained package is ESM.
exports.minify = async (html, options) => {
    const { minify } = await import("html-minifier-next");
    return minify(html, options);
};
