import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { StorageProvider, StoredObject } from "./types.js";

/** Files on the server's disk, for development and for running the pilot on one machine. */
export class LocalStorage implements StorageProvider {
  readonly id = "local" as const;
  readonly archiveFormat = "wav" as const;
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private path(key: string): string {
    const p = resolve(join(this.root, key));
    if (!p.startsWith(this.root + sep)) throw new Error("Storage key escapes the storage root");
    return p;
  }

  async put(key: string, body: Buffer, contentType: string): Promise<StoredObject> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, body);
    return { key, bytes: body.length, contentType };
  }

  async get(obj: Pick<StoredObject, "key">): Promise<Buffer> {
    return readFile(this.path(obj.key));
  }

  async signedUrl(): Promise<string | null> {
    return null; // the API streams local files itself
  }

  async delete(obj: Pick<StoredObject, "key">): Promise<void> {
    await rm(this.path(obj.key), { force: true });
  }
}
