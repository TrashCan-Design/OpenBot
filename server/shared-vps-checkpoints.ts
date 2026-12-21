import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { writeFileAtomic } from "./atomic.ts";
import type { TurnOwner } from "./turn-resources.ts";

const checkpoint = z.object({
  alias: z.string(), threadId: z.string(), generation: z.string(),
  at: z.number(), lastTool: z.string().regex(/^[a-z_]{1,80}$/).optional(),
});
type Checkpoint = z.infer<typeof checkpoint>;

export class SharedVpsCheckpoints {
  private rows: Checkpoint[] = [];
  private readonly file?: string;
  private readonly last = new WeakMap<TurnOwner, string>();

  constructor(file?: string) {
    this.file = file;
    if (file && existsSync(file)) {
      try { this.rows = z.array(checkpoint).parse(JSON.parse(readFileSync(file, "utf8"))); }
      catch { console.warn("Shared desktop resume points could not be loaded."); }
    }
  }

  completed(owner: TurnOwner, name: string) {
    if (/^[a-z_]{1,80}$/.test(name)) this.last.set(owner, name);
  }

  pause(alias: string, owner: TurnOwner) {
    const { threadId, generation } = owner;
    this.rows = this.rows.filter(row => row.alias !== alias || row.threadId !== threadId);
    this.rows.push({ alias, threadId, generation, at: Date.now(), lastTool: this.last.get(owner) });
    this.save();
  }

  forThread(alias: string, threadId: string) {
    return this.rows.find(row => row.alias === alias && row.threadId === threadId && row.at > Date.now() - 86_400_000);
  }

  observed(alias: string, threadId: string) {
    const row = this.forThread(alias, threadId);
    if (!row) return;
    this.rows = this.rows.filter(item => item !== row);
    this.save();
    return row;
  }

  private save() {
    this.rows = this.rows.filter(row => row.at > Date.now() - 86_400_000).slice(-128);
    if (!this.file) return;
    try { writeFileAtomic(this.file, JSON.stringify(this.rows), { mode: 0o600 }); }
    catch { console.warn("Shared desktop resume point available only in this session."); }
  }
}
