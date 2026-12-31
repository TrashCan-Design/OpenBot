import { randomUUID } from "node:crypto";
import type { Audience } from "../audience.ts";
import type { TurnOwner, TurnResources } from "../turn-resources.ts";
import type { ComputerControl } from "../computer-control.ts";
import type { DualBrowserContext } from "./dual-browser.ts";

export interface NativeDesktopAdmissionDeps {
  resources: Pick<TurnResources, "holder" | "claim" | "release">;
  generations: ReadonlyMap<string, string>;
  audienceOf(threadId: string): Audience;
  resource(context: DualBrowserContext): string;
  humanHeld(context: DualBrowserContext, resource: string): boolean;
  humanControls?(context: DualBrowserContext, resource: string): boolean;
  viewerControls?(context: DualBrowserContext, resource: string): boolean;
  busy(context: DualBrowserContext): boolean;
  boundComputer(owner: TurnOwner): string | undefined;
  bind(owner: TurnOwner, resource: string): Promise<void>;
}

const sameOwner = (a: TurnOwner | undefined, b: TurnOwner | undefined) => Boolean(a && b && a.threadId === b.threadId && a.generation === b.generation);

export function personHoldsDesktopSeat(controls: Pick<ComputerControl, "snapshot">, sharedVmKey: string, seat: string): boolean {
  return seat === `computer:vm:${sharedVmKey}` && controls.snapshot("desktop:local/shared").held || controls.snapshot(seat).held;
}

export function createNativeDesktopAdmission(deps: NativeDesktopAdmissionDeps) {
  const reservations = new Map<string, { resource: string; owner: TurnOwner; users: number; context: DualBrowserContext }>();
  let sweep: ReturnType<typeof setInterval> | undefined, stopped = false;
  function check(context: DualBrowserContext, expectedResource?: string, human: boolean | "viewer" = false) {
    if (stopped) throw new Error("Native desktop admission stopped.");
    if (deps.audienceOf(context.threadId) !== "team") throw new Error("This audience needs its own desktop before GUI browsing is available.");
    const resource = deps.resource(context);
    if (!/^computer:(vm|vps):.+$/.test(resource) || expectedResource && resource !== expectedResource) throw new Error("The native browser desktop changed.");
    const humanAllowed = human === "viewer" ? deps.viewerControls?.(context, resource) : human && deps.humanControls?.(context, resource);
    if (human === "viewer" && !humanAllowed) throw new Error("The controlling browser view no longer owns this desktop.");
    if (deps.humanHeld(context, resource) && !humanAllowed || deps.busy(context)) throw new Error("The desktop is held or its lifecycle is changing.");
    const browser = deps.resources.holder(`browser:${context.session}`), computer = deps.resources.holder(resource);
    if (browser && deps.generations.get(browser.threadId) !== browser.generation) throw new Error("The browser turn is no longer current.");
    const reservation = reservations.get(context.session);
    if (reservation && (reservation.resource !== resource || !sameOwner(computer, reservation.owner))) throw new Error("The desktop reservation is no longer held.");
    if (computer && !sameOwner(browser, computer) && !(reservation?.resource === resource && sameOwner(computer, reservation.owner))) throw new Error("Another turn owns the browser's desktop.");
    if (browser) {
      const bound = deps.boundComputer(browser);
      if (bound && bound !== resource) throw new Error("This turn is bound to a different computer.");
      if (bound === resource && !sameOwner(computer, browser)) throw new Error("The browser turn no longer owns its desktop.");
    }
    return { resource, browser };
  }
  function releaseIdle(session: string): void {
    const reservation = reservations.get(session);
    if (!reservation || reservation.users) return;
    try { if (deps.humanControls?.(reservation.context, reservation.resource)) { check(reservation.context, reservation.resource, true); return; } } catch {}
    reservations.delete(session); deps.resources.release(reservation.owner);
  }
  function retainHumanReservations(): void {
    if (sweep || ![...reservations.values()].some(entry => entry.users === 0)) return;
    sweep = setInterval(() => {
      for (const session of reservations.keys()) releaseIdle(session);
      if (![...reservations.values()].some(entry => entry.users === 0)) { clearInterval(sweep); sweep = undefined; }
    }, 1000); sweep.unref();
  }
  async function admit(context: DualBrowserContext, current: () => void, viewer = false): Promise<void | (() => void)> {
    current();
    const captured = check(context, undefined, viewer ? "viewer" : false);
    let release: (() => void) | undefined;
    if (captured.browser) await deps.bind(captured.browser, captured.resource);
    else {
      let reservation = reservations.get(context.session);
      if (reservation && (reservation.resource !== captured.resource || !context.profile && reservation.owner.threadId !== context.threadId || !sameOwner(deps.resources.holder(captured.resource), reservation.owner))) throw new Error("The desktop reservation changed.");
      if (!reservation) {
        const owner = { threadId: context.threadId, generation: `native-viewer-${randomUUID()}` };
        if (!deps.resources.claim(captured.resource, owner)) throw new Error("Another turn is waiting for the desktop.");
        reservation = { resource: captured.resource, owner, users: 0, context }; reservations.set(context.session, reservation);
      }
      reservation.context = context;
      const held = reservation; held.users++;
      let released = false;
      release = () => { if (!released) { released = true; if (reservations.get(context.session) === held && --held.users === 0) { releaseIdle(context.session); retainHumanReservations(); } } };
    }
    try {
      current();
      const admitted = check(context, captured.resource, viewer ? "viewer" : false);
      if (!sameOwner(captured.browser, admitted.browser) && (captured.browser || admitted.browser)) throw new Error("The browser's desktop admission owner changed.");
      if (captured.browser && !sameOwner(deps.resources.holder(captured.resource), captured.browser)) throw new Error("The browser did not acquire its desktop.");
      return release;
    } catch (error) { release?.(); throw error; }
  }
  return {
    audienceOf: deps.audienceOf,
    guestCurrent(context: DualBrowserContext): void { check(context); },
    guestExportCurrent(context: DualBrowserContext): void {
      const admitted = check(context, undefined, true);
      if (admitted.browser && admitted.browser.threadId !== context.threadId) throw new Error("Another actor owns the native browser export.");
    },
    guestEgressCurrent(context: DualBrowserContext): void {
      const admitted = check(context, undefined, true), computer = deps.resources.holder(admitted.resource), reservation = reservations.get(context.session);
      if (admitted.browser?.threadId === context.threadId && deps.boundComputer(admitted.browser) === admitted.resource && sameOwner(computer, admitted.browser)) return;
      if (reservation?.resource === admitted.resource && sameOwner(computer, reservation.owner) && (reservation.users > 0 || deps.humanControls?.(context, admitted.resource))) return;
      if (!computer && deps.humanControls?.(context, admitted.resource)) return;
      throw new Error("The native browser has no current turn or held viewer reservation.");
    },
    guestAdmit: (context: DualBrowserContext, current: () => void) => admit(context, current),
    guestViewerAdmit: (context: DualBrowserContext, current: () => void) => admit(context, current, true),
    guestViewerCurrent(context: DualBrowserContext): void { check(context, undefined, "viewer"); },
    closeAll(): void { stopped = true; clearInterval(sweep); sweep = undefined; for (const reservation of reservations.values()) deps.resources.release(reservation.owner); reservations.clear(); },
  };
}
