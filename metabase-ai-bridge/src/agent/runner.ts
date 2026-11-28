import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Agent } from "@cursor/sdk";
import { config, cursorEnabled } from "../config.js";
import { MetabaseClient, type MetabaseAuth } from "../metabase-client.js";
import type { SseWriter } from "../sse/aisdk.js";
import {
  buildMetabaseCustomTools,
  profileSystemPrompt,
} from "../tools/metabase-tools.js";

export type AgentRequest = {
  message: string;
  profileId: string;
  conversationId: string;
  context?: unknown;
  auth: MetabaseAuth;
  assistantMessageId?: string;
  userMessageId?: string;
  signal?: AbortSignal;
};

function summarizeContext(context: unknown): string {
  if (!context || typeof context !== "object") return "";
  try {
    const raw = JSON.stringify(context);
    return raw.length > 6000 ? `${raw.slice(0, 6000)}…` : raw;
  } catch {
    return "";
  }
}

async function runMockAgent(req: AgentRequest, sse: SseWriter): Promise<void> {
  const client = new MetabaseClient(config.metabaseUrl, req.auth);
  const tools = buildMetabaseCustomTools(client);
  const messageId = sse.startMessage({
    messageId: req.assistantMessageId,
    userMessageId: req.userMessageId,
  });

  sse.text(
    `[mock] Cursor bridge is running without CURSOR_API_KEY. Conversation ${req.conversationId}, profile ${req.profileId}, messageId ${messageId}.\n`,
  );

  try {
    const user = await client.currentUser();
    sse.text(`Signed in as ${user.common_name ?? user.email}. `);
  } catch (err) {
    sse.text(
      `Could not read /api/user/current (${err instanceof Error ? err.message : String(err)}). `,
    );
  }

  const toolCallId = randomUUID();
  sse.toolStart(toolCallId, "list_databases");
  sse.toolInput(toolCallId, "list_databases", {});
  try {
    const out = await tools.list_databases.execute({});
    sse.toolOutput(toolCallId, out);
    sse.text(`Found databases: ${JSON.stringify(out)}. `);
  } catch (err) {
    sse.toolError(
      toolCallId,
      err instanceof Error ? err.message : String(err),
    );
  }

  if (req.profileId === "sql") {
    const sqlToolId = randomUUID();
    const demoSql =
      "SELECT 1 AS ok -- replace with a real query after setting CURSOR_API_KEY";
    sse.toolStart(sqlToolId, "propose_sql_edit");
    sse.toolInput(sqlToolId, "propose_sql_edit", {
      buffer_id: "qb",
      sql: demoSql,
    });
    const proposed = await tools.propose_sql_edit.execute({
      buffer_id: "qb",
      sql: demoSql,
      explanation: "Mock SQL proposal from bridge",
    });
    sse.toolOutput(sqlToolId, proposed);
    sse.data("code_edit", {
      buffer_id: "qb",
      mode: "rewrite",
      value: demoSql,
    });
  }

  sse.text(
    "Set CURSOR_API_KEY and restart the bridge to use the real Cursor agent.",
  );
  sse.finish("stop");
  sse.done();
}

function applySideEffects(
  toolName: string,
  output: unknown,
  sse: SseWriter,
): void {
  if (!output || typeof output !== "object") return;
  const obj = output as Record<string, unknown>;
  if (toolName === "propose_sql_edit" || obj.kind === "code_edit") {
    sse.data("code_edit", {
      buffer_id: typeof obj.buffer_id === "string" ? obj.buffer_id : "qb",
      mode: typeof obj.mode === "string" ? obj.mode : "rewrite",
      value: typeof obj.value === "string" ? obj.value : "",
    });
  }
  if (toolName === "navigate_to" || obj.kind === "navigate_to") {
    if (typeof obj.path === "string" && obj.path) {
      sse.data("navigate_to", obj.path);
    }
  }
}

async function runCursorAgent(req: AgentRequest, sse: SseWriter): Promise<void> {
  mkdirSync(config.workspaceDir, { recursive: true });
  const client = new MetabaseClient(config.metabaseUrl, req.auth);
  const customTools = buildMetabaseCustomTools(client);

  sse.startMessage({
    messageId: req.assistantMessageId,
    userMessageId: req.userMessageId,
  });

  const contextBlock = summarizeContext(req.context);
  // This account may not allow custom systemPrompt — put instructions in the user turn.
  const userPrompt = [
    profileSystemPrompt(req.profileId),
    "",
    "User request:",
    req.message,
    contextBlock
      ? `\n<metabase_context>\n${contextBlock}\n</metabase_context>`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  console.log("[agent] creating Cursor local agent", {
    model: config.cursorModel,
    profileId: req.profileId,
    conversationId: req.conversationId,
  });

  let agent;
  try {
    agent = await Agent.create({
      apiKey: config.cursorApiKey,
      model: { id: config.cursorModel },
      // Keep MCP capability so customTools are offered; block host coding tools.
      tools: ["mcp"],
      disallowedTools: ["shell", "edit", "read", "grep", "glob", "ls", "task"],
      local: {
        cwd: config.workspaceDir,
        // customTools shape matches SDKCustomTool; cast keeps our lighter local type.
        customTools: customTools as never,
      },
    });
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    console.error("[agent] Agent.create failed", text);
    sse.error(`Cursor Agent.create failed: ${text}`);
    sse.finish("error");
    sse.done();
    return;
  }

  console.log("[agent] send()", { agentId: agent.agentId });
  const run = await agent.send(userPrompt);
  if (req.signal) {
    const onAbort = () => {
      console.warn("[agent] abort → run.cancel()");
      void run.cancel();
    };
    if (req.signal.aborted) onAbort();
    else req.signal.addEventListener("abort", onAbort, { once: true });
  }

  const seenToolStarts = new Set<string>();

  for await (const event of run.stream()) {
    if (req.signal?.aborted) break;
    switch (event.type) {
      case "assistant": {
        for (const block of event.message.content) {
          if (block.type === "text") {
            sse.text(block.text);
          }
          if (block.type === "tool_use") {
            if (!seenToolStarts.has(block.id)) {
              seenToolStarts.add(block.id);
              sse.toolStart(block.id, block.name);
              sse.toolInput(block.id, block.name, block.input);
            }
          }
        }
        break;
      }
      case "tool_call": {
        const id = event.call_id || randomUUID();
        if (!seenToolStarts.has(id)) {
          seenToolStarts.add(id);
          sse.toolStart(id, event.name);
          if (event.args !== undefined) {
            sse.toolInput(id, event.name, event.args);
          }
        }
        if (event.status === "completed") {
          sse.toolOutput(id, event.result ?? {});
          applySideEffects(event.name, event.result, sse);
        } else if (event.status === "error") {
          sse.toolError(
            id,
            typeof event.result === "string"
              ? event.result
              : JSON.stringify(event.result ?? "tool error"),
          );
        }
        break;
      }
      default:
        break;
    }
  }

  const result = await run.wait();
  if (result.status === "cancelled") {
    sse.error("Cancelled");
    sse.finish("other");
  } else if (result.status === "error") {
    const errText =
      result.error?.message ??
      (typeof result.error === "string" ? result.error : "Cursor agent failed");
    sse.error(errText);
    sse.finish("error");
  } else {
    sse.finish("stop");
  }
  sse.done();

  await agent[Symbol.asyncDispose]();
}

export async function runAgentTurn(
  req: AgentRequest,
  sse: SseWriter,
): Promise<void> {
  if (!cursorEnabled()) {
    if (!config.allowMock) {
      sse.startMessage({
        messageId: req.assistantMessageId,
        userMessageId: req.userMessageId,
      });
      sse.error("CURSOR_API_KEY is not configured");
      sse.finish("error");
      sse.done();
      return;
    }
    await runMockAgent(req, sse);
    return;
  }
  await runCursorAgent(req, sse);
}
