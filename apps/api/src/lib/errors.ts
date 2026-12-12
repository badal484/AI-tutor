/** One error envelope for the API (LLD conventions) and typed errors for the pipeline. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** A provider key or setting is missing; never retried. */
export class ConfigError extends Error {
  override name = "ConfigError";
}

/** The input can't be processed (corrupt audio, empty speech); retrying won't help. */
export class NonRetryableError extends Error {
  override name = "NonRetryableError";
}

/** A provider failed in a way that may succeed on retry (timeouts, 429, 5xx). */
export class ProviderError extends Error {
  override name = "ProviderError";
  constructor(
    message: string,
    readonly provider: string,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
  }
}

export function isRetryable(err: unknown): boolean {
  if (err instanceof ConfigError || err instanceof NonRetryableError) return false;
  if (err instanceof ProviderError) return err.retryable;
  return true;
}
