import type { ChildProcessWithoutNullStreams } from "node:child_process";

export class AcpProcessOwnership {
  private readonly children = new Map<ChildProcessWithoutNullStreams, { cleanup?: () => void; stopping?: Promise<boolean> }>();
  private readonly kill: (child: ChildProcessWithoutNullStreams) => Promise<boolean>;

  constructor(kill: (child: ChildProcessWithoutNullStreams) => Promise<boolean>) {
    this.kill = kill;
  }

  own(child: ChildProcessWithoutNullStreams, cleanup?: () => void): ChildProcessWithoutNullStreams {
    this.children.set(child, { cleanup });
    child.once("close", () => { void this.stop(child); });
    child.once("error", () => { void this.stop(child); });
    return child;
  }

  stop(child: ChildProcessWithoutNullStreams): Promise<boolean> {
    const owned = this.children.get(child);
    if (!owned) return Promise.resolve(true);
    return owned.stopping ??= Promise.resolve().then(() => this.kill(child)).catch(() => false).then((stopped) => {
      if (stopped) {
        this.children.delete(child);
        owned.cleanup?.();
      } else owned.stopping = undefined;
      return stopped;
    });
  }

  async stopAll(): Promise<boolean> {
    return (await Promise.all([...this.children.keys()].map((child) => this.stop(child)))).every(Boolean);
  }
}
