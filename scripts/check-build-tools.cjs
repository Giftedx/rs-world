const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createRequire } = require("node:module");
const webpack = require("webpack");
const WebpackDevServer = require("webpack-dev-server");

async function check() {
    process.env.NODE_ENV = "development";
    const cra = require("react-scripts/config/webpackDevServer.config");
    const { devServer } = require("../craco.config");
    const options = devServer(cra(undefined, "localhost"));
    const compiler = webpack({ mode: "development", entry: {}, infrastructureLogging: { level: "error" } });
    const server = new WebpackDevServer({ ...options, host: "127.0.0.1", port: 0 }, compiler);
    await server.start();
    try {
        const response = await fetch(`http://127.0.0.1:${server.server.address().port}/robots.txt`);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cross-origin-opener-policy"), "same-origin");
        assert.equal(response.headers.get("cross-origin-embedder-policy"), "require-corp");
        assert.equal(await response.text(), require("node:fs").readFileSync("public/robots.txt", "utf8"));
    } finally {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }

    const plugin = createRequire(require.resolve("html-webpack-plugin"));
    assert.equal(plugin.resolve("html-minifier-terser"), require.resolve("html-minifier-terser"));
    assert.equal(plugin("html-minifier-terser/package.json").name, "@rs-world/html-minifier");
    const html = await plugin("html-minifier-terser").minify(
        '<main>World</main><!-- remove --><script src="/viewer.js"></script>',
        { removeComments: true, minifyJS: true, minifyCSS: true },
    );
    assert.equal(html, '<main>World</main><script src="/viewer.js"></script>');
    assert.equal(typeof require("typescript").createProgram, "function");
    const proxy = createRequire(require.resolve("http-proxy-agent"));
    const emitter = new EventEmitter();
    const connected = proxy("@tootallnate/once").default(emitter, "connect");
    emitter.emit("connect", "ok");
    assert.deepEqual(await connected, ["ok"]);

    const loader = createRequire(require.resolve("@svgr/plugin-svgo"));
    const svg = loader("svgo").optimize('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1"/></svg>');
    assert.match(svg.data, /<svg/);
    const select = createRequire(require.resolve("css-select"));
    assert.equal(select("css-what").parse("svg > path")[0][2].name, "path");
    const styled = '<svg xmlns="http://www.w3.org/2000/svg"><style>.a > path{fill:red}</style><g class="a"><path d="M0 0h1"/></g></svg>';
    assert.match(loader("svgo").optimize(styled, { plugins: ["inlineStyles"] }).data, /<path[^>]* style="fill:red"/);
    // renderkid prints the build errors of html-webpack-plugin. Its css-select fails without a matching domutils.
    const render = createRequire(require.resolve("renderkid"));
    const list = render("htmlparser2").parseDocument('<ul><li class="a">one</li><li>two</li></ul>');
    assert.equal(render("css-select").selectOne("ul > li.a + li", list).children[0].data, "two");
    assert.equal(typeof require("@svgr/webpack"), "function");
    assert.equal(typeof require("resolve-url-loader"), "function");
    assert.equal(require("serialize-javascript")({ value: 1 }), '{"value":1}');
}

const deadline = setTimeout(() => process.exit(1), 15000);
check().finally(() => clearTimeout(deadline));
