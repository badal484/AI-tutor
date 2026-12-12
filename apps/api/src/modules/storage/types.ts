/**
 * Storage for answer audio. Swappable so audio can stay on ImageKit or move to R2 (or S3) without
 * touching the pipeline: the open decision is listed in the PR.
 */
export interface StoredObject {
  key: string;
  fileId?: string; // provider id needed to delete (ImageKit)
  bytes: number;
  contentType: string;
}

export interface StorageProvider {
  readonly id: "local" | "imagekit";
  /** The audio format this provider archives: WAV where allowed, m4a where WAV isn't accepted. */
  readonly archiveFormat: "wav" | "m4a";
  /** Store privately; never readable without a signed URL or server-side read. */
  put(key: string, body: Buffer, contentType: string): Promise<StoredObject>;
  get(obj: Pick<StoredObject, "key" | "fileId">): Promise<Buffer>;
  /** Short-lived URL for playback, or null when the API should stream the bytes itself. */
  signedUrl(obj: Pick<StoredObject, "key" | "fileId">, ttlSeconds: number): Promise<string | null>;
  /** Delete for good (consent withdrawal); also clears any CDN copy. */
  delete(obj: Pick<StoredObject, "key" | "fileId">): Promise<void>;
}
