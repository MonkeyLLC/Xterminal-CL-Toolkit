import type { MetabaseClient } from "../metabase-client.js";

type CustomTool = {
  description: string;
  inputSchema: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<unknown>;
};

function asString(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function asNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/** Tools exposed to Cursor via local.customTools (no Metabase MCP). */
export function buildMetabaseCustomTools(client: MetabaseClient): Record<
  string,
  CustomTool
> {
  return {
    list_databases: {
      description: "List Metabase databases the current user can see.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      async execute() {
        const { data } = await client.listDatabases();
        return data.map((d) => ({ id: d.id, name: d.name }));
      },
    },

    search_content: {
      description:
        "Search Metabase for tables, questions, dashboards, models, and metrics by keyword.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search keywords" },
        },
        required: ["query"],
      },
      async execute(args) {
        const q = asString(args.query).trim();
        if (!q) return { results: [] };
        const { data } = await client.search(q);
        return {
          results: data.map((row) => ({
            id: row.id,
            name: row.name,
            model: row.model,
            description: row.description ?? null,
          })),
        };
      },
    },

    list_tables: {
      description: "List tables in a Metabase database (schema metadata).",
      inputSchema: {
        type: "object",
        properties: {
          database_id: { type: "number" },
        },
        required: ["database_id"],
      },
      async execute(args) {
        const databaseId = asNumber(args.database_id);
        if (databaseId === undefined) {
          return { isError: true, content: [{ type: "text", text: "database_id required" }] };
        }
        const meta = await client.tableMetadata(databaseId);
        return {
          tables: (meta.tables ?? []).slice(0, 100).map((t) => ({
            id: t.id,
            name: t.name,
            display_name: t.display_name ?? t.name,
            schema: t.schema ?? null,
          })),
        };
      },
    },

    execute_sql: {
      description:
        "Run a read-oriented SQL query against a Metabase database and return a small preview of rows. Prefer SELECT. Always confirm destructive statements with the user first.",
      inputSchema: {
        type: "object",
        properties: {
          database_id: { type: "number" },
          sql: { type: "string" },
        },
        required: ["database_id", "sql"],
      },
      async execute(args) {
        const databaseId = asNumber(args.database_id);
        const sql = asString(args.sql).trim();
        if (databaseId === undefined || !sql) {
          return {
            isError: true,
            content: [{ type: "text", text: "database_id and sql are required" }],
          };
        }
        try {
          const result = await client.runNativeSql(databaseId, sql);
          if (result.error) {
            return {
              isError: true,
              content: [{ type: "text", text: String(result.error) }],
            };
          }
          const cols = result.data?.cols?.map((c) => c.name) ?? [];
          const rows = (result.data?.rows ?? []).slice(0, 50);
          return {
            columns: cols,
            row_count: result.data?.rows?.length ?? rows.length,
            preview_rows: rows,
          };
        } catch (err) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: err instanceof Error ? err.message : String(err),
              },
            ],
          };
        }
      },
    },

    propose_sql_edit: {
      description:
        "Propose SQL for the Metabase native SQL editor. Use when the user asks to generate or fix SQL in the editor. buffer_id is usually \"qb\".",
      inputSchema: {
        type: "object",
        properties: {
          buffer_id: {
            type: "string",
            description: 'Editor buffer id, typically "qb"',
          },
          sql: { type: "string", description: "Full SQL to place in the editor" },
          explanation: {
            type: "string",
            description: "Short explanation shown to the user",
          },
        },
        required: ["sql"],
      },
      async execute(args) {
        return {
          kind: "code_edit",
          buffer_id: asString(args.buffer_id, "qb") || "qb",
          mode: "rewrite",
          value: asString(args.sql),
          explanation: asString(args.explanation),
        };
      },
    },

    navigate_to: {
      description:
        "Ask the Metabase UI to navigate to a path (e.g. /question/12 or /dashboard/3).",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string" },
        },
        required: ["path"],
      },
      async execute(args) {
        return {
          kind: "navigate_to",
          path: asString(args.path),
        };
      },
    },
  };
}

export function profileSystemPrompt(profileId: string): string {
  const common = `You are the AI assistant embedded inside Metabase (replacing Metabot).
You help users explore data with the provided tools.
Never invent table or column names — use list_databases, list_tables, and search_content first.
Keep answers concise. Prefer tools over guessing.
Do not use shell or file editing — only the provided Metabase tools.`;

  switch (profileId) {
    case "sql":
      return `${common}

You are in SQL-editor mode. Your job is to produce or fix SQL.
Always finish by calling propose_sql_edit with the full SQL.
Optionally call execute_sql to validate first.
Do not dump long SQL only in chat text without propose_sql_edit.`;
    case "nlq":
      return `${common}

Natural-language querying mode: search content, inspect tables, run SQL when needed, and explain results clearly.`;
    case "document-generate-content":
      return `${common}

Help generate analytical content for documents. Prefer concrete queries and short explanations.`;
    default:
      return `${common}

General Metabase assistant mode (chat sidebar / AI exploration).`;
  }
}
