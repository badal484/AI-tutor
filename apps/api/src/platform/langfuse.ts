import { ProviderError } from "../lib/errors.js";
import { statusIsRetryable } from "../modules/assessment/providers/types.js";

/** Where LLM traces live, for the delete_user workflow (LLD privacy: "deleted by user id tag"). */
export interface TraceStore {
  /** Deletes every trace tagged with this hashed user id; returns how many were found. */
  deleteUser(userIdHash: string): Promise<number>;
}

const PAGE = 100;
const MAX_PAGES = 200;

/** Langfuse public API: list traces by userId, then bulk-delete them by id. */
export class LangfuseTraceStore implements TraceStore {
  private readonly base: string;
  private readonly auth: string;

  constructor(
    publicKey: string,
    secretKey: string,
    baseUrl = "https://cloud.langfuse.com",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.base = baseUrl.replace(/\/+$/, "");
    this.auth = `Basic ${Buffer.from(`${publicKey}:${secretKey}`).toString("base64")}`;
  }

  async deleteUser(userIdHash: string): Promise<number> {
    const ids: string[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const q = new URLSearchParams({ userId: userIdHash, limit: String(PAGE), page: String(page) });
      const res = await this.call(`/api/public/traces?${q.toString()}`, { method: "GET" });
      const body = (await res.json()) as { data?: { id?: unknown }[]; meta?: { totalPages?: number } };
      const found = (body.data ?? []).map((t) => t.id).filter((id): id is string => typeof id === "string");
      ids.push(...found);
      const last = body.meta?.totalPages ?? (found.length < PAGE ? page : page + 1);
      if (found.length === 0 || page >= last) break;
    }
    for (let i = 0; i < ids.length; i += PAGE) {
      await this.call("/api/public/traces", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ traceIds: ids.slice(i, i + PAGE) }),
      });
    }
    return ids.length;
  }

  private async call(path: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), authorization: this.auth },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new ProviderError(`langfuse request failed: ${(err as Error).message}`, "langfuse", true);
    }
    if (!res.ok)
      throw new ProviderError(
        `langfuse answered ${res.status}`,
        "langfuse",
        statusIsRetryable(res.status),
        res.status,
      );
    return res;
  }
}
