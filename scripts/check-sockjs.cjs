const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { createRequire } = require("node:module");
const sock = createRequire(require.resolve("sockjs"));
const WebSocket = require("ws");

async function check() {
  assert.equal(sock("websocket-driver/package.json").version, require("../package.json").resolutions["websocket-driver"]);
  const server = http.createServer();
  const echo = require("sockjs").createServer({ log() {} });
  echo.on("connection", connection => connection.on("data", data => connection.write(data)));
  echo.installHandlers(server, { prefix: "/test" });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const client = new WebSocket("ws://127.0.0.1:" + server.address().port + "/test/websocket");
  try {
    await once(client, "open");
    const response = once(client, "message");
    client.send("viewer");
    assert.equal((await response)[0].toString(), "viewer");
  } finally {
    client.terminate();
    server.close();
  }
}
const deadline = setTimeout(() => process.exit(1), 5000);
check().finally(() => clearTimeout(deadline));
