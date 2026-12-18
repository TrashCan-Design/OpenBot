import type { ComputerControl } from "../computer-control.ts";

export function releaseUnscopedComputerControl(controls: Pick<ComputerControl, "releaseUnleased">, key: string): void {
  // A sign-in card carries no lease and cannot release shared native desktop control.
  if (!/^computer:(vm|vps):/.test(key)) controls.releaseUnleased(key);
}

export async function computerControlRequest(input: {
  controls: ComputerControl;
  key: string;
  action: string;
  lease?: string;
  requireLease?: boolean;
  changing: boolean;
  current(): void;
  export(): Promise<void>;
  beforeTake?(current: () => void): Promise<void>;
}) {
  const { controls, key, action, lease } = input;
  input.current();
  if (input.requireLease && !lease) return { status: 400, body: { error: "A controlLeaseId is required for this shared browser profile." } };
  if (action === "take" && input.changing) return { status: 409, body: { error: "This computer is being changed; wait before taking control." } };
  if (lease) {
    if (action === "take") {
      if (input.beforeTake && !controls.snapshot(key).held) {
        const current = () => {
          input.current();
          if (controls.snapshot(key).held) throw Object.assign(new Error("The computer was taken while preparing control."), { status: 409 });
        };
        current(); await input.beforeTake(current); current();
      }
      const result = controls.acquireLease(key, lease, { armed: true });
      return { status: 200, body: { ...result.snapshot, owned: result.owned, acquired: result.acquired } };
    }
    if (action === "check" || action === "renew") return { status: 200, body: { ...controls.snapshot(key), owned: action === "renew" ? controls.beat(key, lease) : controls.ownsLease(key, lease) } };
    if (action === "release") {
      if (controls.ownsLease(key, lease)) { await input.export(); input.current(); }
      const result = controls.releaseLease(key, lease);
      return { status: 200, body: { ...result.snapshot, released: result.released } };
    }
  } else {
    if (action === "take") return { status: 200, body: controls.take(key) };
    if (action === "release") { await input.export(); input.current(); return { status: 200, body: controls.release(key) }; }
  }
  return { status: 400, body: { error: "action must be take, release, check, or renew; check and renew need a controlLeaseId" } };
}
