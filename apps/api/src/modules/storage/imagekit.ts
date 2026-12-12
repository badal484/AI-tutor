import ImageKit, { toFile } from "@imagekit/nodejs";
import { ConfigError, ProviderError } from "../../lib/errors.js";
import type { StorageProvider, StoredObject } from "./types.js";

/**
 * ImageKit Media Library storage for answer audio.
 *
 * What ImageKit's docs say (checked 12 Dec 2026):
 * - Files uploaded with isPrivateFile=true can only be read through a signed URL (or a named
 *   transformation), and a file's private flag can't be changed after upload.
 * - Signed URLs carry ik-s (signature) and ik-t (expiry); after expiry they return 401.
 * - Its list of uploadable non-image types includes mp3 and m4a but not wav, so audio is archived as
 *   m4a (AAC 96 kbps mono 16 kHz) and decoded back to WAV for scoring.
 * - Delete removes the file and all its versions; the CDN cache is purged separately, done here.
 * - The old "imagekit" npm package is deprecated in favour of "@imagekit/nodejs", used here.
 */
/** The part of the SDK client used here, so tests can pass a fake. */
export type ImageKitClient = Pick<ImageKit, "files" | "helper" | "cache">;

export class ImageKitStorage implements StorageProvider {
  readonly id = "imagekit" as const;
  readonly archiveFormat = "m4a" as const;
  private client: ImageKitClient | null;

  constructor(
    private readonly privateKey: string | undefined,
    private readonly urlEndpoint: string | undefined,
    private readonly folder: string,
    private readonly fetchImpl: typeof fetch = fetch,
    client?: ImageKitClient,
  ) {
    this.client = client ?? null;
  }

  private ik(): ImageKitClient {
    if (!this.privateKey || !this.urlEndpoint) {
      throw new ConfigError(
        "IMAGEKIT_PRIVATE_KEY and IMAGEKIT_URL_ENDPOINT must be set when STORAGE_PROVIDER=imagekit",
      );
    }
    this.client ??= new ImageKit({ privateKey: this.privateKey });
    return this.client;
  }

  /**
   * The ImageKit path for one of this app's keys. Keys stay as the app wrote them (tmp/..., audio/...),
   * so checks such as "is this a temporary recording" work the same on every provider; only ImageKit
   * calls see the folder. A key that is already a full path (starting with /) is used as it is.
   */
  private path(key: string): string {
    if (key.startsWith("/")) return key;
    const root = this.folder.replace(/^\/+|\/+$/g, "");
    return root ? `/${root}/${key}` : `/${key}`;
  }

  async put(key: string, body: Buffer, contentType: string): Promise<StoredObject> {
    const full = this.path(key);
    const cut = full.lastIndexOf("/");
    const fileName = full.slice(cut + 1);
    const folder = full.slice(0, cut) || "/";
    try {
      const res = await this.ik().files.upload({
        file: await toFile(body, fileName, { type: contentType }),
        fileName,
        folder,
        isPrivateFile: true,
        useUniqueFileName: false,
        overwriteFile: false,
      });
      if (!res.fileId || !res.filePath)
        throw new ProviderError("ImageKit upload returned no fileId", "imagekit", true);
      if (res.filePath !== full)
        throw new ProviderError(`ImageKit stored the file at an unexpected path`, "imagekit", false);
      return { key, fileId: res.fileId, bytes: body.length, contentType };
    } catch (err) {
      if (err instanceof ProviderError || err instanceof ConfigError) throw err;
      throw wrap("upload", err);
    }
  }

  async signedUrl(obj: Pick<StoredObject, "key">, ttlSeconds: number): Promise<string> {
    return this.ik().helper.buildSrc({
      urlEndpoint: this.urlEndpoint!,
      src: this.path(obj.key),
      signed: true,
      expiresIn: ttlSeconds,
    });
  }

  async get(obj: Pick<StoredObject, "key">): Promise<Buffer> {
    const url = await this.signedUrl(obj, 300);
    const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok)
      throw new ProviderError(
        `ImageKit download returned ${res.status}`,
        "imagekit",
        res.status >= 500 || res.status === 429,
        res.status,
      );
    return Buffer.from(await res.arrayBuffer());
  }

  async delete(obj: Pick<StoredObject, "key" | "fileId">): Promise<void> {
    if (!obj.fileId) throw new Error("ImageKit delete needs the fileId saved at upload");
    try {
      await this.ik().files.delete(obj.fileId);
    } catch (err) {
      if ((err as { status?: number }).status !== 404) throw wrap("delete", err);
    }
    try {
      // Purge cached copies so a signed URL issued before the delete stops working at the CDN too.
      await this.ik().cache.invalidation.create({
        url: `${this.urlEndpoint!.replace(/\/$/, "")}${this.path(obj.key)}`,
      });
    } catch {
      // best effort: signed URLs from this app expire within minutes anyway
    }
  }
}

function wrap(op: string, err: unknown): Error {
  const status = (err as { status?: number }).status;
  if (status === 401 || status === 403) return new ConfigError(`ImageKit rejected the private key (${op})`);
  return new ProviderError(
    `ImageKit ${op} failed: ${(err as Error).message}`,
    "imagekit",
    status === undefined || status === 429 || status >= 500,
    status,
  );
}
