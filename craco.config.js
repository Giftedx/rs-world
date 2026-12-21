const fs = require("fs");
const path = require("path");
const webpack = require("webpack");
const { when, whenDev, addBeforeLoader, loaderByName } = require("@craco/craco");

const ThreadsPlugin = require("threads-plugin");
const JsonMinimizerPlugin = require("json-minimizer-webpack-plugin");

const express = require("express");

function resolveCacheRev() {
    if (process.env.REACT_APP_CACHE_REV !== undefined) {
        return process.env.REACT_APP_CACHE_REV;
    }
    try {
        const cachesPath = path.join(__dirname, "caches", "caches.json");
        const list = JSON.parse(fs.readFileSync(cachesPath, "utf8"));
        if (
            Array.isArray(list) &&
            list.length > 0 &&
            list.every(
                (entry) =>
                    entry &&
                    entry.game !== "oldschool" &&
                    typeof entry.revision === "number" &&
                    entry.revision <= 474,
            )
        ) {
            return "289";
        }
    } catch {}
    return "all";
}

module.exports = {
    jest: {
        configure: (config) => {
            // Jest 27 reads the ESM main entry instead of the package's require export.
            config.moduleNameMapper = {
                ...config.moduleNameMapper,
                "^usehooks-ts$": require.resolve("usehooks-ts"),
            };
            return config;
        },
    },
    webpack: {
        configure: (webpackConfig) => {
            const glslLoader = {
                test: /\.(glsl|vs|fs)$/,
                loader: "ts-shader-loader",
            };

            // Kind of a hack to get the glsl loader to work
            // https://github.com/dilanx/craco/issues/486
            for (const rule of webpackConfig.module.rules) {
                if (rule.oneOf) {
                    rule.oneOf.unshift(glslLoader);
                    break;
                }
            }

            webpackConfig.module.rules.push({
                resourceQuery: /url/,
                type: "asset/resource",
            });
            webpackConfig.module.rules.push({
                resourceQuery: /source/,
                type: "asset/source",
            });

            // addBeforeLoader(webpackConfig, loaderByName('file-loader'), glslLoader);

            webpackConfig.resolve.fallback = {
                fs: false,
            };

            webpackConfig.resolve.extensions = [".web.js", ...webpackConfig.resolve.extensions];

            webpackConfig.optimization.minimizer.push(new JsonMinimizerPlugin());

            webpackConfig.plugins.push(
                new webpack.DefinePlugin({
                    "process.env.REACT_APP_CACHE_REV": JSON.stringify(resolveCacheRev()),
                }),
            );

            return webpackConfig;
        },
        plugins: [new ThreadsPlugin()],
    },
    devServer: ({ https, onBeforeSetupMiddleware, onAfterSetupMiddleware, ...config }) => ({
        ...config,
        server: https ? { type: "https", options: https === true ? {} : https } : "http",
        headers: {
            ...config.headers,
            "Cross-Origin-Opener-Policy": "same-origin",
            "Cross-Origin-Embedder-Policy": "require-corp",
        },
        client: {
            ...config.client,
            overlay: {
                errors: true,
                warnings: false,
                runtimeErrors: (error) =>
                    !(error instanceof DOMException && error.name === "AbortError"),
            },
        },
        setupMiddlewares(middlewares, devServer) {
            // CRA 5 calls close() on exit. webpack-dev-server 5 uses stopCallback().
            devServer.close ??= devServer.stopCallback.bind(devServer);
            onBeforeSetupMiddleware(devServer);
            devServer.app.use("/caches", express.static("caches"));
            // Keep CRA's redirects and service worker fallback after webpack's handlers.
            onAfterSetupMiddleware({ app: { use: (handler) => middlewares.push(handler) } });
            return middlewares;
        },
    }),
};
