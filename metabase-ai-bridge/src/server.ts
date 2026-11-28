import express from "express";
import cors from "cors";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { runAgentTurn } from "./agent/runner.js";
import { createSseWriter } from "./sse/aisdk.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, "../public");

export function createBridgeApp() {
  const app = express();
  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json({ limit: "4mb" }));
  app.use(express.static(publicDir));

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      cursor: Boolean(config.cursorApiKey),
      mock: !config.cursorApiKey && config.allowMock,
      metabaseUrl: config.metabaseUrl,
    });
  });

  app.post("/api/metabot/agent-streaming", async (req, res) => {
    const body = req.body ?? {};
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) {
      res.status(400).json({ message: "message is required" });
      return;
    }

    const cookie = req.header("cookie") ?? undefined;
    const sessionToken =
      req.header("x-metabase-session") ??
      (typeof req.query.session === "string" ? req.query.session : undefined);

    if (!cookie && !sessionToken) {
      res.status(401).json({ message: "Missing Metabase session" });
      return;
    }

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const sse = createSseWriter(res);
    const ac = new AbortController();
    // Only cancel when the client drops the response; request "close" fires after
    // the body is consumed and would abort the Cursor run immediately.
    res.on("close", () => {
      if (!res.writableEnded) {
        ac.abort();
      }
    });

    const profileId =
      typeof body.profile_id === "string" && body.profile_id
        ? body.profile_id
        : "internal";
    const conversationId =
      typeof body.conversation_id === "string" && body.conversation_id
        ? body.conversation_id
        : randomUUID();

    try {
      await runAgentTurn(
        {
          message,
          profileId,
          conversationId,
          context: body.context,
          auth: { cookie, sessionToken },
          assistantMessageId:
            typeof body.assistant_message_id === "string"
              ? body.assistant_message_id
              : undefined,
          userMessageId:
            typeof body.user_message_id === "string"
              ? body.user_message_id
              : undefined,
          signal: ac.signal,
        },
        sse,
      );
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      try {
        sse.error(text);
        sse.finish("error");
        sse.done();
      } catch {
        if (!res.writableEnded) res.end();
      }
    }
  });

  return app;
}

export function startBridgeServer() {
  const app = createBridgeApp();
  return app.listen(config.port, "0.0.0.0", () => {
    console.log(
      `[bridge] listening on http://127.0.0.1:${config.port} (metabase=${config.metabaseUrl}, cursor=${Boolean(config.cursorApiKey)})`,
    );
  });
}
