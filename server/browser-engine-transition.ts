import { launchSettingsKey } from "./browser-launch-key.ts";
import type { BrowserSpawnSpec } from "./browser-runtime.ts";
import { dualBrowserSpec } from "./browser-dual-routing.ts";

export function assertCurrentBrowserEngine(current: BrowserSpawnSpec | undefined, next: BrowserSpawnSpec): void {
  if (current && (dualBrowserSpec(current) || dualBrowserSpec(next)) && launchSettingsKey(current) !== launchSettingsKey(next)) {
    throw new Error("Browser launch settings changed. Refresh the browser after its engine transition.");
  }
}

interface TransitionGate {
  owner: string | null; releasing: boolean; agents: number; humans: number;
  calls: number; dispatched: number; uncertain: boolean; closing: boolean;
  ready: boolean; spec?: BrowserSpawnSpec; idleClose?: Promise<void>;
  reopened: "idle" | "restart" | null;
}

interface Transition {
  session: string;
  next: BrowserSpawnSpec;
  gate: TransitionGate;
  key?: string;
  busy(): boolean;
  listeners: ReadonlySet<(session: string) => void | Promise<void>>;
  close(session: string, spec: BrowserSpawnSpec, current?: () => void): Promise<boolean>;
  retire(): Promise<void>;
  forget(): void;
  changed(): void;
  current?(): void;
}

const switching = new WeakMap<TransitionGate, Promise<void>>();

export async function retireBrowserForEngineSwitch(input: Transition): Promise<void> {
  input.current?.();
  const pending = switching.get(input.gate);
  if (pending) { await pending; return retireBrowserForEngineSwitch(input); }
  const { gate, next } = input;
  const old = gate.spec;
  const key = old ? launchSettingsKey(old) : input.key;
  if (key === undefined || key === launchSettingsKey(next)) return;
  const check = () => {
    input.current?.();
    if (gate.owner !== null || gate.releasing || gate.agents || gate.humans || gate.calls || gate.dispatched || gate.uncertain || input.busy()) {
      throw new Error("The browser is busy or has an uncertain action; cannot switch engines.");
    }
  };
  if (gate.closing) throw new Error("The browser is closing; cannot switch engines.");
  check();
  if (!old) throw new Error("The previous browser launch settings are unavailable.");
  gate.closing = true;
  gate.ready = false;
  let finish!: () => void;
  gate.idleClose = new Promise<void>((resolve) => { finish = resolve; });
  input.changed();
  let closeAttempted = false;
  const work = async () => {
    try {
      for (const listener of input.listeners) { await listener(input.session); check(); }
      closeAttempted = true;
      if (!await input.close(input.session, old, input.current)) throw new Error("The previous browser could not be closed before switching engines.");
      check();
      await input.retire();
      check();
      input.forget();
      gate.spec = next;
      gate.reopened = "restart";
    } catch (error) {
      if (closeAttempted) gate.uncertain = true;
      throw error;
    } finally {
      gate.closing = false;
      gate.idleClose = undefined;
      finish();
      input.changed();
    }
  };
  const promise = work();
  switching.set(gate, promise);
  try { await promise; } finally { if (switching.get(gate) === promise) switching.delete(gate); }
}
