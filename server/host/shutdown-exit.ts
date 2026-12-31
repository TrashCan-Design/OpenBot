export function createShutdownExit(deps: {
  closeSessions(): void; closeMessages(): void; disposeOAuth(): void; releaseLease(): void;
  flushWithin(timeoutMs: number): Promise<boolean>; restart(): boolean; restartCode: number;
  exit(code: number): void;
}): (code: number) => void {
  return (code) => {
    let finished = false;
    const finish = (exitCode: number) => {
      if (finished) return;
      finished = true;
      try { deps.closeSessions(); }
      catch {
        console.error("Session persistence failed during shutdown; account sign-in will be required again.");
        exitCode = 1;
      }
      deps.closeMessages(); deps.disposeOAuth(); deps.releaseLease();
      deps.exit(deps.restart() && exitCode === 0 ? deps.restartCode : exitCode);
    };
    void deps.flushWithin(1_000).then((done) => {
      if (!done) console.error("bus: the canonical event log did not finish writing at exit; the newest thread history may be incomplete.");
      finish(code);
    }, (error: unknown) => {
      console.error("bus: canonical event log flush failed; the newest thread history may be incomplete.", error);
      finish(code);
    });
  };
}
