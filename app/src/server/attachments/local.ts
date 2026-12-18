import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AttachmentBucket } from "./storage.ts";

export function localAttachments(root: string): AttachmentBucket {
  const directory = join(root, "attachments");
  const path = (key: string) => {
    if (!/^attachments\/[0-9a-f-]{36}$/.test(key)) throw Error("Invalid attachment key");
    return join(root, key);
  };
  return {
    async put(key, bytes) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(path(key), bytes, { flag: "wx", mode: 0o600 });
    },
    async get(key) {
      try {
        const data = await readFile(path(key));
        return { arrayBuffer: async () => new Uint8Array(data).buffer };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    async delete(key) {
      try {
        await unlink(path(key));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    },
  };
}
