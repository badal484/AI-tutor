import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, ProviderError } from "../src/lib/errors.js";
import { ImageKitStorage, type ImageKitClient } from "../src/modules/storage/imagekit.js";
import { LocalStorage } from "../src/modules/storage/local.js";
import { tempDir } from "./helpers.js";

describe("local storage", () => {
  it("stores, reads and deletes, and has no public URL", async () => {
    const { dir, cleanup } = await tempDir();
    try {
      const s = new LocalStorage(dir);
      const obj = await s.put("a/b.wav", Buffer.from("abc"), "audio/wav");
      expect(obj).toEqual({ key: "a/b.wav", bytes: 3, contentType: "audio/wav" });
      expect((await s.get(obj)).toString()).toBe("abc");
      expect(await s.signedUrl()).toBeNull();
      await s.delete(obj);
      expect(existsSync(join(dir, "a/b.wav"))).toBe(false);
    } finally {
      await cleanup();
    }
  });
  it("refuses keys that escape its folder", async () => {
    const s = new LocalStorage("/tmp/ai-tutor-root");
    await expect(s.put("../evil.wav", Buffer.from(""), "audio/wav")).rejects.toThrow(/escapes/);
  });
});

function fakeClient(opts: { uploadError?: unknown; deleteError?: unknown } = {}) {
  const calls: Record<string, unknown[]> = { upload: [], delete: [], buildSrc: [], purge: [] };
  const client = {
    files: {
      upload: async (args: unknown) => {
        calls.upload!.push(args);
        if (opts.uploadError) throw opts.uploadError;
        const a = args as { folder: string; fileName: string };
        return { fileId: "file_123", filePath: `${a.folder}/${a.fileName}` };
      },
      delete: async (id: string) => {
        calls.delete!.push(id);
        if (opts.deleteError) throw opts.deleteError;
      },
    },
    helper: {
      buildSrc: (args: unknown) => {
        calls.buildSrc!.push(args);
        const a = args as { urlEndpoint: string; src: string; expiresIn: number };
        return `${a.urlEndpoint}${a.src}?ik-t=${a.expiresIn}&ik-s=sig`;
      },
    },
    cache: { invalidation: { create: async (args: unknown) => void calls.purge!.push(args) } },
  } as unknown as ImageKitClient;
  return { client, calls };
}

const endpoint = "https://ik.imagekit.io/demo";

describe("ImageKit storage", () => {
  it("uploads as a private file in the audio folder, archived as m4a", async () => {
    const { client, calls } = fakeClient();
    const s = new ImageKitStorage("private_x", endpoint, "/ai-tutor/pilot-audio", fetch, client);
    expect(s.archiveFormat).toBe("m4a");
    const obj = await s.put("abc.m4a", Buffer.from("aac"), "audio/mp4");
    expect(obj).toEqual({
      key: "abc.m4a",
      fileId: "file_123",
      bytes: 3,
      contentType: "audio/mp4",
    });
    expect(calls.upload![0]).toMatchObject({
      fileName: "abc.m4a",
      folder: "/ai-tutor/pilot-audio",
      isPrivateFile: true,
      overwriteFile: false,
    });
  });

  it("keeps the app's key, so a temporary recording still reads as one", async () => {
    const { client, calls } = fakeClient();
    const s = new ImageKitStorage("private_x", endpoint, "/ai-tutor/", fetch, client);
    const obj = await s.put("tmp/u1/s1/0.m4a", Buffer.from("aac"), "audio/mp4");
    expect(obj.key).toBe("tmp/u1/s1/0.m4a");
    expect(calls.upload![0]).toMatchObject({ folder: "/ai-tutor/tmp/u1/s1", fileName: "0.m4a" });
    expect(await s.signedUrl(obj, 60)).toBe(`${endpoint}/ai-tutor/tmp/u1/s1/0.m4a?ik-t=60&ik-s=sig`);
    await s.delete(obj);
    expect(calls.purge![0]).toEqual({ url: `${endpoint}/ai-tutor/tmp/u1/s1/0.m4a` });
  });

  it("gives short-lived signed URLs and reads through them", async () => {
    const { client, calls } = fakeClient();
    const seen: string[] = [];
    const s = new ImageKitStorage(
      "private_x",
      endpoint,
      "/f",
      (async (url: string) => {
        seen.push(url);
        return new Response("bytes", { status: 200 });
      }) as typeof fetch,
      client,
    );
    expect(await s.signedUrl({ key: "/f/a.m4a" }, 600)).toBe(`${endpoint}/f/a.m4a?ik-t=600&ik-s=sig`);
    expect(calls.buildSrc![0]).toMatchObject({ signed: true, expiresIn: 600 });
    expect((await s.get({ key: "/f/a.m4a" })).toString()).toBe("bytes");
    expect(seen[0]).toContain("ik-s=");
  });

  it("deletes by fileId and purges the CDN copy", async () => {
    const { client, calls } = fakeClient();
    const s = new ImageKitStorage("private_x", endpoint, "/f", fetch, client);
    await s.delete({ key: "/f/a.m4a", fileId: "file_123" });
    expect(calls.delete).toEqual(["file_123"]);
    expect(calls.purge![0]).toEqual({ url: `${endpoint}/f/a.m4a` });
  });

  it("treats an already-deleted file as deleted", async () => {
    const { client } = fakeClient({ deleteError: Object.assign(new Error("not found"), { status: 404 }) });
    await expect(
      new ImageKitStorage("k", endpoint, "/f", fetch, client).delete({ key: "/f/a", fileId: "x" }),
    ).resolves.toBeUndefined();
  });

  it("maps errors: a rejected key is a setting to fix, an outage can be retried", async () => {
    const bad = new ImageKitStorage(
      "k",
      endpoint,
      "/f",
      fetch,
      fakeClient({ uploadError: Object.assign(new Error("no"), { status: 401 }) }).client,
    );
    await expect(bad.put("a.m4a", Buffer.from(""), "audio/mp4")).rejects.toBeInstanceOf(ConfigError);
    const down = new ImageKitStorage(
      "k",
      endpoint,
      "/f",
      fetch,
      fakeClient({ uploadError: Object.assign(new Error("busy"), { status: 503 }) }).client,
    );
    await expect(down.put("a.m4a", Buffer.from(""), "audio/mp4")).rejects.toMatchObject({ retryable: true });
    await expect(down.put("a.m4a", Buffer.from(""), "audio/mp4")).rejects.toBeInstanceOf(ProviderError);
  });

  it("names the missing settings", async () => {
    await expect(
      new ImageKitStorage(undefined, undefined, "/f").put("a", Buffer.from(""), "audio/mp4"),
    ).rejects.toThrow(/IMAGEKIT_PRIVATE_KEY/);
  });
});
