// @vitest-environment happy-dom
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CloudScreenPreview } from "./CloudScreenPreview";

let root: Root;
let props: Parameters<typeof CloudScreenPreview>[0];
const draw = (patch: Partial<typeof props> = {}) => {
  props = { ...props, ...patch };
  act(() => { flushSync(() => root.render(createElement(CloudScreenPreview, props))); });
};
const click = (text: string) => {
  const button = [...document.querySelectorAll("button")].find(button => button.textContent?.includes(text));
  expect(button).toBeDefined();
  act(() => button!.click());
};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  props = {
    src: "data:image/png;base64,fixture", name: "Alpha", error: null, starting: false, opening: false, disabled: false,
    onOpen: vi.fn(), onRetry: vi.fn(), onTakeControl: vi.fn(), onExpandedChange: vi.fn(),
  };
  draw();
  act(() => document.querySelector("img")!.dispatchEvent(new Event("load")));
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

it("keeps an expanded preview read-only when input is paused", () => {
  draw({ expanded: true, onTakeControl: undefined });
  expect(document.body.textContent).not.toContain("Take control");
  expect(document.querySelector("img")).not.toBeNull();
  click("Exit fullscreen");
  expect(props.onExpandedChange).toHaveBeenCalledWith(false);
});

it("expands the existing read-only preview and acquires authority only through the explicit action", () => {
  const image = document.querySelector("img")!;
  draw({ expanded: true });
  expect(document.querySelectorAll("img")).toHaveLength(1);
  expect(document.querySelector("img")).toBe(image);
  expect(document.querySelector("[data-observe-expanded=true]")).not.toBeNull();
  expect(document.querySelector("canvas, input, [role=application]")).toBeNull();
  expect(image.closest("button")!.disabled).toBe(true);
  expect(image.closest("button")!.textContent).not.toContain("Open");
  act(() => image.closest("button")!.click());
  expect(props.onOpen).not.toHaveBeenCalled();
  expect(props.onTakeControl).not.toHaveBeenCalled();
  click("Take control");
  expect(props.onTakeControl).toHaveBeenCalledOnce();
  click("Exit fullscreen");
  expect(props.onExpandedChange).toHaveBeenCalledWith(false);
  draw({ expanded: false });
  expect(document.querySelector("img")).toBe(image);
});

it("cleans up Escape handling when observation closes", () => {
  draw({ expanded: true });
  act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(props.onExpandedChange).toHaveBeenCalledTimes(1);
  draw({ expanded: false });
  act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(props.onExpandedChange).toHaveBeenCalledTimes(1);
  expect(props.onTakeControl).not.toHaveBeenCalled();
});
