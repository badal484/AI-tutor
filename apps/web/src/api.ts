/** Thin client for the pilot API. Tokens live in localStorage on the device that uses them. */
export const API_URL =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") || "http://localhost:8080";

export interface PilotQuestion {
  id: string;
  part: 1 | 2 | 3;
  question: string;
  bullets?: string[];
}
export interface PilotConfig {
  consentVersion: string;
  accentGroups: string[];
  questions: PilotQuestion[];
}
export interface BlindItem {
  id: string;
  part: number;
  question: string;
  durationMs: number;
  createdAt: string;
}

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, init);
  if (!res.ok) {
    let code = "http_error";
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: { code: string; message: string } };
      if (body.error) ({ code, message } = body.error);
    } catch {
      // not JSON
    }
    throw new ApiFailure(res.status, code, message);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const getConfig = () => call<PilotConfig>("/v1/pilot/config");

export function uploadAnswer(
  token: string,
  fields: Record<string, string>,
  audio: Blob,
  filename: string,
  idempotencyKey: string,
) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append("audio", audio, filename);
  return call<{ id: string; durationMs: number }>("/v1/pilot/items", {
    method: "POST",
    headers: { "x-recorder-token": token, "idempotency-key": idempotencyKey },
    body: form,
  });
}

export const getQueue = (token: string) =>
  call<{ graderId: string; items: BlindItem[] }>("/v1/pilot/queue", { headers: { "x-grader-token": token } });

/** A playable URL: the storage provider's short-lived signed URL, or a local object URL of the bytes. */
export async function getAudio(token: string, id: string): Promise<{ url: string; local: boolean }> {
  const res = await fetch(`${API_URL}/v1/pilot/items/${id}/audio`, {
    headers: { "x-grader-token": token, accept: "application/json" },
  });
  if (!res.ok)
    throw new ApiFailure(res.status, "audio_failed", `Couldn't load the recording (${res.status})`);
  if (res.headers.get("content-type")?.includes("application/json")) {
    return { url: ((await res.json()) as { url: string }).url, local: false };
  }
  return { url: URL.createObjectURL(await res.blob()), local: true };
}

export const submitLabel = (token: string, id: string, body: Record<string, number | string>) =>
  call(`/v1/pilot/items/${id}/labels`, {
    method: "POST",
    headers: { "x-grader-token": token, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
