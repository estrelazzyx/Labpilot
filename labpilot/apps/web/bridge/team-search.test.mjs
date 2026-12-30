import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { createTeamSearch, publicSearchQuery } from "./team-search.mjs";

async function broker(t, handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return createTeamSearch("http://127.0.0.1:" + server.address().port + "/search");
}

test("only an explicit loopback broker and bounded public keywords are accepted", () => {
  for (const endpoint of [undefined, "https://search.example.org/search", "http://127.0.0.1:7676/other",
    "http://user@127.0.0.1:7676/search", "http://127.0.0.1:7676/search?key=value"]) assert.equal(createTeamSearch(endpoint), null);
  for (const query of ["home/private", "127.0.0.1", "user@example.org", "secret value", "a".repeat(121), "域名 example.org", "sk-12345678901234567890", "密钥值"]) {
    assert.throws(() => publicSearchQuery(query), /公开关键词/);
  }
  assert.equal(publicSearchQuery("  Ｐython ISO 规范 "), "Python ISO 规范");
});

test("broker results have a payload budget; local/private and credentialed URLs are rejected", async t => {
  const search = await broker(t, (_, response) => {
    const urls = ["https://[::1]/x", "https://2130706433/x", "http://docs.python.org/", "https://pc.localhost/",
      "https://user@docs.python.org/", "https://docs.python.org:223/", "https://docs.python.org/3/", "https://docs.python.org/3/"];
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      results: urls.map(url => ({ url, title: "Documentation", snippet: "Official docs" })),
    }));
  });
  assert.deepEqual((await search("Python docs", new AbortController().signal)).map(item => item.url), ["https://docs.python.org/3/"]);
  const oversized = await broker(t, (_, response) =>
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ results: [], padding: "x".repeat(32768) })));
  await assert.rejects(oversized("Python docs", new AbortController().signal), /size limit/);
});

test("broker redirects are rejected without reaching the redirected path", async t => {
  const received = [];
  const search = await broker(t, (request, response) => {
    received.push(request.url);
    response.writeHead(307, { Location: "/must-not-follow" }).end();
  });
  await assert.rejects(search("Python docs", new AbortController().signal));
  assert.deepEqual(received, ["/search"]);
});
