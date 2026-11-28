import http from "node:http";
import httpProxy from "http-proxy";
import { config } from "./config.js";

/**
 * Front door for the running Metabase JAR:
 * - /api/metabot/agent-streaming → Cursor bridge
 * - everything else → Metabase
 */
export function startProxyServer() {
  const proxy = httpProxy.createProxyServer({
    xfwd: true,
  });

  proxy.on("error", (err, _req, res) => {
    console.error("[proxy] error", err.message);
    if (res && "writeHead" in res && !res.headersSent) {
      (res as http.ServerResponse).writeHead(502, {
        "Content-Type": "application/json",
      });
      (res as http.ServerResponse).end(
        JSON.stringify({ message: "proxy error", error: err.message }),
      );
    }
  });

  const server = http.createServer((req, res) => {
    const url = req.url ?? "/";
    const toBridge = url.startsWith("/api/metabot/agent-streaming");
    const target = toBridge
      ? `http://127.0.0.1:${config.port}`
      : config.metabaseUrl;

    if (toBridge) {
      console.log(`[proxy] → bridge ${req.method} ${url}`);
    }

    proxy.web(req, res, { target, changeOrigin: true });
  });

  server.listen(config.proxyPort, "0.0.0.0", () => {
    console.log(
      `[proxy] http://127.0.0.1:${config.proxyPort} → metabase ${config.metabaseUrl}, bridge :${config.port}`,
    );
  });

  return server;
}
