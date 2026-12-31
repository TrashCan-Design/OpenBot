import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TrajectoryLoggingRow } from "./TrajectoryLoggingRow";

const fixture = vi.hoisted(() => ({
  values: [] as unknown[], index: 0, api: vi.fn(), dispatch: vi.fn(), config: {} as unknown,
  effect: undefined as (() => () => void) | undefined,
}));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useEffect: (effect: typeof fixture.effect) => { fixture.effect = effect; },
  useState: (initial: unknown) => {
    const index = fixture.index++;
    if (!(index in fixture.values)) fixture.values[index] = initial;
    return [fixture.values[index], (value: unknown) => { fixture.values[index] = value; }];
  },
}));
vi.mock("@/state/store", () => ({ api: fixture.api, useStore: () => ({ state: { config: fixture.config }, dispatch: fixture.dispatch }) }));
type Node = ReactElement<{ children?: ReactNode; disabled?: boolean; onClick?: () => Promise<void> }>;
const nodes = (value: ReactNode): Node[] => Children.toArray(value).flatMap(child => isValidElement(child)
  ? [child as Node, ...nodes((child as Node).props.children)] : []);
function render() {
  let tree: ReactNode = null;
  function Capture() { fixture.index = 0; tree = TrajectoryLoggingRow(); return tree; }
  const html = renderToStaticMarkup(createElement(Capture));
  const controls = nodes(tree).filter(node => node.props.onClick);
  return { html, download: controls[0]!.props, toggle: controls[1]!.props };
}
async function load(turns: number) {
  fixture.api.mockResolvedValueOnce({ totalBytes: 1420000000, turns, steps: 31840, frameCount: 22190 });
  render();
  const cleanup = fixture.effect!();
  await Promise.resolve();
  cleanup();
  return render();
}
beforeEach(() => {
  fixture.config = {};
  fixture.values = [];
  fixture.dispatch.mockReset();
  fixture.api.mockReset();
});
afterEach(() => { vi.unstubAllGlobals(); });

it("defaults off and refreshes the displayed disk usage when enabled", async () => {
  expect(render().html).toContain('aria-checked="false"');
  expect((await load(0)).download.disabled).toBe(true);
  const config = { features: { trajectoryLogging: true } };
  fixture.api.mockResolvedValueOnce(config);
  await render().toggle.onClick!();
  expect(fixture.api).toHaveBeenCalledWith("/api/config", { method: "PATCH", body: '{"features":{"trajectoryLogging":true}}' });
  fixture.config = config;
  expect(fixture.dispatch).toHaveBeenCalledWith({ type: "configStatus", config: fixture.config });
  const row = await load(4210);
  expect(row.html).toContain('aria-checked="true"');
  expect(row.html).toContain("1.42 GB used · 4,210 episodes · 31,840 steps · 22,190 screenshots");
  expect(row.download.disabled).toBe(false);
});

it("streams the download, disables it in flight and shows a failed request inline", async () => {
  const row = await load(1);
  const pipeTo = vi.fn();
  vi.stubGlobal("window", { showSaveFilePicker: async () => ({ createWritable: async () => "disk" }) });
  const fetch = vi.fn().mockResolvedValueOnce({ ok: true, body: { pipeTo } }).mockResolvedValueOnce({ ok: false });
  vi.stubGlobal("fetch", fetch);
  const task = row.download.onClick!();
  expect(render().download.disabled).toBe(true);
  await task;
  expect(fetch).toHaveBeenCalledWith("/api/trajectories/export");
  expect(pipeTo).toHaveBeenCalledWith("disk");
  await render().download.onClick!();
  expect(render().html).toContain('role="alert"');
  expect(render().download.disabled).toBe(false);
});

it("cancels the archive stream on a disk error and ignores only picker dismissal", async () => {
  const row = await load(1);
  const abort = new DOMException("Aborted", "AbortError");
  const picker = vi.fn().mockRejectedValueOnce(abort).mockResolvedValueOnce({
    createWritable: vi.fn().mockRejectedValueOnce(abort),
  });
  const cancel = vi.fn();
  const fetch = vi.fn().mockResolvedValue(new Response(new ReadableStream({ cancel })));
  vi.stubGlobal("window", { showSaveFilePicker: picker });
  vi.stubGlobal("fetch", fetch);
  await row.download.onClick!();
  expect(fetch).not.toHaveBeenCalled();
  expect(render().html).not.toContain('role="alert"');
  await render().download.onClick!();
  expect(cancel).toHaveBeenCalledOnce();
  expect(render().html).toContain('role="alert"');
  expect(render().download.disabled).toBe(false);
});
