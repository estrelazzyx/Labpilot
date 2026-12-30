import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer, request } from "node:https";
import { join } from "node:path";

const testName = "companion.test";

export async function companionTestProxy(root, targetPort) {
  const cert = join(root, "test-certificate.pem");
  const key = join(root, "test-key.pem");
  const nss = join(root, ".pki", "nssdb");
  await mkdir(nss, { recursive: true });
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-noenc", "-days", "2", "-keyout", key, "-out", cert,
    "-subj", "/CN=" + testName, "-addext", "subjectAltName=DNS:" + testName,
    "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "extendedKeyUsage=serverAuth"], { stdio: "ignore" });
  execFileSync("certutil", ["-N", "-d", "sql:" + nss, "--empty-password"]);
  execFileSync("certutil", ["-A", "-d", "sql:" + nss, "-n", testName, "-t", "C,,", "-i", cert]);
  const certificate = await readFile(cert);
  const server = createServer({ key: await readFile(key), cert: certificate }, (req, res) => {
    const headers = {};
    for (const head of ["host", "origin", "cookie", "content-type", "content-length"]) {
      if (req.headers[head] !== undefined) headers[head] = req.headers[head];
    }
    const upstream = httpRequest({ hostname: "127.0.0.1", port: targetPort, path: req.url, method: req.method, headers }, reply => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    res.on("close", () => { if (!res.writableEnded) upstream.destroy(); });
    req.pipe(upstream);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  const address = "https://" + testName + ":" + port;

  function client(path, options = {}) {
    const { method = "GET", headers = {}, body } = options;
    return new Promise((resolve, reject) => {
      const req = request({ hostname: "127.0.0.1", port, path, method, servername: testName, ca: certificate,
        headers: { host: testName + ":" + port, ...headers } }, res => {
        res.resume();
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers }));
      });
      req.on("error", reject);
      req.end(body);
    });
  }
  return { address, client, close() { server.closeAllConnections(); server.close(); },
    browserArgs: ["--host-resolver-rules=MAP " + testName + " 127.0.0.1"], home: root };
}
