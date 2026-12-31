import { describe, expect, it } from "vitest";
import { LENT_SCREEN_TOOLS } from "../electron/lent-screen-tools.mjs";
import { createToolListNormalizer } from "./mcp-tool-schema.ts";
import { computerListBudget, isBrowserLookup, listsComputerTool } from "./computer-tool-list.ts";
import { CUA_DRIVER_041_LINUX_TOOLS, CUA_DRIVER_041_MACOS_TOOLS, CUA_DRIVER_WINDOWS_TOOLS } from "./testing/cua-driver-tools.ts";

const SCREEN_WORK = [
  "list_apps", "list_windows", "get_window_state", "get_accessibility_tree", "get_desktop_state", "get_screen_size",
  "get_cursor_position", "launch_app", "kill_app", "bring_to_front", "set_window_frame", "click", "double_click", "right_click",
  "drag", "type_text", "press_key", "hotkey", "set_value", "scroll", "move_cursor", "zoom", "clipboard_read", "clipboard_write",
  "start_session", "end_session", "verify_state", "invoke_menu",
];
const DRIVER_BROWSER = ["page", "get_browser_state", "browser_prepare", "browser_navigate", "browser_click", "browser_type",
  "browser_dialog", "browser_set_input_files", "browser_download", "browser_pointer"];

describe("a turn's computer", () => {
  it("recognizes web lookups without narrowing explicit desktop and mixed tasks", () => {
    expect(isBrowserLookup("open wikipedia and search for worrld war 2")).toBe(true);
    expect(isBrowserLookup("Please read https://example.org")).toBe(true);
    for (const text of ["open Wikipedia in Firefox", "search the web and paste into an app", "list windows", "open terminal"]) {
      expect(isBrowserLookup(text)).toBe(false);
    }
  });

  it("lists the screen work of Windows' 57 driver tools beside the built-in browser, and none of the driver's upkeep", () => {
    expect(CUA_DRIVER_WINDOWS_TOOLS).toHaveLength(57);
    expect(CUA_DRIVER_WINDOWS_TOOLS.filter((name) => listsComputerTool(name, true))).toEqual(SCREEN_WORK);
  });

  it("keeps the driver's own browser only when no built-in browser is mounted", () => {
    expect(CUA_DRIVER_WINDOWS_TOOLS.filter((name) => listsComputerTool(name, false)).sort()).toEqual([...SCREEN_WORK, ...DRIVER_BROWSER].sort());
  });

  it("keeps every screen tool a lent screen lends, but not the cursor looks or the session read-backs it carries", () => {
    const lent = [...LENT_SCREEN_TOOLS].filter((name) => !DRIVER_BROWSER.includes(name));
    expect(lent.filter((name) => !listsComputerTool(name, true)).sort()).toEqual([
      "escalate_session", "get_agent_cursor_state", "get_session_state", "set_agent_cursor_enabled", "set_agent_cursor_motion", "set_agent_cursor_style",
    ]);
  });

  it("lists 0.41's screen work but never its batch runners, guide, extensions or visual parser", () => {
    expect(CUA_DRIVER_041_MACOS_TOOLS).toHaveLength(62);
    expect(CUA_DRIVER_041_LINUX_TOOLS).toHaveLength(66);
    const added = CUA_DRIVER_041_MACOS_TOOLS.filter((name) => !CUA_DRIVER_WINDOWS_TOOLS.includes(name));
    expect(added.sort()).toEqual(["browser_select", "get_guide", "install_extension", "parse_visual_regions", "run_script", "run_steps"]);
    for (const name of ["run_steps", "run_script", "get_guide", "install_extension", "parse_visual_regions"]) {
      expect(listsComputerTool(name, false), name).toBe(false);
    }
    expect(CUA_DRIVER_041_MACOS_TOOLS.filter((name) => listsComputerTool(name, true))).toEqual(
      [...SCREEN_WORK].sort(),
    );
    expect(CUA_DRIVER_041_LINUX_TOOLS.filter((name) => listsComputerTool(name, true))).toEqual(
      [...SCREEN_WORK, "mouse_button_down", "mouse_button_up", "mouse_drag", "parallel_mouse_drag"].sort(),
    );
    expect(listsComputerTool("browser_select", true)).toBe(false);
    expect(listsComputerTool("browser_select", false)).toBe(true);
  });
});

it("fits only desktop list replies after filtering and retains required fields", () => {
  const normalizer = createToolListNormalizer(undefined, undefined, [], name => listsComputerTool(name, false),
    computerListBudget({ OMB_TOOL_BYTES: "16000" }));
  const inputSchema = { type: "object", properties: { x: { type: "integer" } }, required: ["x"] };
  const response = (id: number) => JSON.stringify({ id, result: { tools: ["run_script", "click"].map(name =>
    ({ name, description: "verbose ".repeat(4000), inputSchema })) } });
  normalizer.observeRequest(JSON.stringify({ id: 1, method: "tools/list" }));
  expect(normalizer.rewriteResponse(response(2))).toBe(response(2));
  const line = normalizer.rewriteResponse(response(1));
  expect(Buffer.byteLength(line)).toBeLessThan(16_000);
  expect(JSON.parse(line).result.tools).toMatchObject([{ name: "click", inputSchema }]);
});
