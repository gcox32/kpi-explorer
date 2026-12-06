/**
 * Where fetched filings and derived text live. Keys are slash-separated paths,
 * e.g. "UBER/0001543151-26-000039.ex-99-1.html" or "UBER/manifest.json".
 *
 * The prototype uses the local filesystem (data/raw/, gitignored). The app will
 * swap in object storage (e.g. Vercel Blob) by implementing this interface; the
 * pipeline code only ever talks to a DocumentStore.
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export interface DocumentStore {
  get(key: string): Promise<string | null>;
  put(key: string, body: string): Promise<void>;
  has(key: string): Promise<boolean>;
  /** Keys directly under a prefix ("UBER/") */
  list(prefix: string): Promise<string[]>;
}

export class FsStore implements DocumentStore {
  constructor(readonly root: string) {}

  private file(key: string) {
    const p = path.resolve(this.root, key);
    if (!p.startsWith(path.resolve(this.root) + path.sep)) throw new Error(`key escapes store: ${key}`);
    return p;
  }
  async get(key: string) {
    try { return await readFile(this.file(key), "utf8"); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }
  async put(key: string, body: string) {
    const p = this.file(key);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, body);
  }
  async has(key: string) {
    return existsSync(this.file(key));
  }
  async list(prefix: string) {
    const dir = this.file(prefix.replace(/\/?$/, "/_")).replace(/_$/, "");
    if (!existsSync(dir)) return [];
    return (await readdir(dir)).map((n) => `${prefix.replace(/\/?$/, "/")}${n}`);
  }
}

/** Nearest ancestor of the cwd that has a package.json: stable whatever directory a script runs from. */
export function repoRoot(from = process.cwd()): string {
  let dir = path.resolve(/*turbopackIgnore: true*/ from);
  while (!existsSync(path.join(dir, "package.json"))) {
    const up = path.dirname(dir);
    if (up === dir) throw new Error(`no package.json above ${from}`);
    dir = up;
  }
  return dir;
}

export const dataDir = () => path.join(repoRoot(), "data");

let store: DocumentStore | undefined;
/** The filing store: KPI_STORE_DIR if set, else <repo>/data/raw. */
export function filingStore(): DocumentStore {
  return (store ??= new FsStore(process.env.KPI_STORE_DIR ?? path.join(dataDir(), "raw")));
}
