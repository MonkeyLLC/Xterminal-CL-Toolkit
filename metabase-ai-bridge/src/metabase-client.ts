export type MetabaseAuth = {
  /** Raw Cookie header from the browser, or a session token. */
  cookie?: string;
  sessionToken?: string;
};

function authHeaders(auth: MetabaseAuth): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  if (auth.cookie) {
    headers.Cookie = auth.cookie;
  }
  if (auth.sessionToken) {
    headers["X-Metabase-Session"] = auth.sessionToken;
  }
  return headers;
}

export class MetabaseClient {
  constructor(
    private readonly baseUrl: string,
    private readonly auth: MetabaseAuth,
  ) {}

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: authHeaders(this.auth),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Metabase ${method} ${path} → ${res.status}: ${text}`);
    }
    if (res.status === 204) {
      return undefined as T;
    }
    return (await res.json()) as T;
  }

  currentUser() {
    return this.request<{ id: number; email: string; common_name?: string }>(
      "GET",
      "/api/user/current",
    );
  }

  listDatabases() {
    return this.request<{ data: Array<{ id: number; name: string }> }>(
      "GET",
      "/api/database",
    );
  }

  search(q: string) {
    const params = new URLSearchParams({
      q,
      limit: "20",
    });
    return this.request<{
      data: Array<{
        id: number;
        name: string;
        model: string;
        description?: string | null;
      }>;
    }>("GET", `/api/search?${params}`);
  }

  runNativeSql(databaseId: number, sql: string) {
    return this.request<{
      data?: { rows?: unknown[][]; cols?: Array<{ name: string }> };
      error?: string;
      status?: string;
    }>("POST", "/api/dataset", {
      database: databaseId,
      type: "native",
      native: { query: sql },
    });
  }

  tableMetadata(databaseId: number) {
    return this.request<{
      tables?: Array<{
        id: number;
        name: string;
        display_name?: string;
        schema?: string | null;
      }>;
    }>("GET", `/api/database/${databaseId}/metadata`);
  }
}
