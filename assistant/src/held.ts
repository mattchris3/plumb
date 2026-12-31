// Files someone sent, held in a private temporary folder until they are used. They are a shop's own books, so they never stay:
// the folder goes when the work is done, when it is pushed out by newer ones, or when nobody touched it for almost an hour.
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

export const IDLE = 55 * 60_000;            // with a look every four minutes, everything is gone within the hour
export const LOOK = 4 * 60_000;
const NAMES = /^plumb-(import|folder|pictures|work)-/;

export class Held<T extends { dir: string }> {
  #closed = false;
  #all = new Map<string, { value: T; who: string; at: number }>();
  /** who: the person asking now. Files are only ever given back to the one who sent them. */
  constructor(private keep: number, private who: () => string, private now: () => number = Date.now) {}

  get(id: string): T | undefined {
    const found = this.#all.get(id);
    if (!found || found.who !== this.who()) return undefined;
    found.at = this.now();
    return found.value;
  }
  async put(id: string, value: T): Promise<void> {
    if (this.#closed) { await rm(value.dir, { recursive: true, force: true }); throw new Error("Plumb is stopping."); }
    this.#all.set(id, { value, who: this.who(), at: this.now() });
    if (this.#all.size > this.keep) await this.#drop([...this.#all].sort((a, b) => a[1].at - b[1].at)[0]![0]);
  }
  async done(id: string): Promise<void> { if (this.get(id)) await this.#drop(id); }
  async sweep(): Promise<void> { for (const [id, held] of [...this.#all]) if (this.now() - held.at >= IDLE) await this.#drop(id); }
  dirs(): string[] { return [...this.#all.values()].map((h) => h.value.dir); }
  /** Plumb is stopping: everything goes, and nothing new is taken in. */
  async clear(): Promise<void> {
    this.#closed = true;
    for (const id of [...this.#all.keys()]) await this.#drop(id);
  }

  async #drop(id: string) {
    const dir = this.#all.get(id)?.value.dir;
    this.#all.delete(id);
    if (dir) await rm(dir, { recursive: true, force: true }).catch((error) => console.error(`  [files] ${dir} could not be deleted: ${(error as Error).message}`));
  }
}

/** Folders that no longer belong to anyone, such as those of a Plumb that was stopped before it could tidy up. olderThan: how long untouched, in milliseconds. */
export async function removeLeftovers(where: string, olderThan: number, inUse: string[] = [], now = Date.now()): Promise<number> {
  let gone = 0;
  for (const name of (await readdir(where).catch(() => [] as string[])).filter((n) => NAMES.test(n) && !inUse.includes(join(where, n)))) {
    const path = join(where, name), at = await stat(path).then((s) => s.mtimeMs, () => null);
    if (at !== null && now - at >= olderThan) { await rm(path, { recursive: true, force: true }).catch(() => {}); gone++; }
  }
  return gone;
}
