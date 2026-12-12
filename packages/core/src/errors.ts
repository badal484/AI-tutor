/** An API answer that wasn't 2xx, with the API's error code (for example `session_active`). */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
