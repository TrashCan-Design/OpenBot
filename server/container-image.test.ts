import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BASE_IMAGE, IMAGE_LAYER_VERSION, managedImageDockerfile } from "./container-image.ts";

describe("managed desktop browser defaults", () => {
  it.skipIf(process.platform === "win32")("configures Qutebrowser and masks Firefox autostart while keeping explicit Firefox and profiles", () => {
    const root = mkdtempSync(join(tmpdir(), "openbot-desktop-browser-"));
    try {
      const home = join(root, "home"), helpers = join(root, "helpers"), profile = join(home, ".mozilla", "firefox"), firefox = join(root, "firefox-esr");
      mkdirSync(profile, { recursive: true });
      writeFileSync(join(profile, "cookies.sqlite"), "private profile");
      writeFileSync(firefox, "#!/bin/sh\nprintf 'explicit Firefox'", { mode: 0o755 });
      const dockerfile = managedImageDockerfile();
      const setup = dockerfile.split("\n").find(line => line.startsWith("RUN [") && line.includes('"openbot-desktop-browser"'));
      expect(setup).toBeDefined();
      const [shell, flag, script, name, imageHome, imageHelpers, binary] = JSON.parse(setup!.slice(4)) as string[];
      expect(imageHome).toBe("/home/cua");
      expect(imageHelpers).toBe("/usr/share/xfce4/helpers");
      expect(binary).toBe("/usr/local/bin/qutebrowser");
      const qute = join(root, "qutebrowser");
      mkdirSync(join(home, ".config/xfce4"), { recursive: true });
      writeFileSync(join(home, ".config/xfce4/helpers.rc"), "WebBrowser=firefox-esr\nTerminalEmulator=xfce4-terminal\n");
      execFileSync(shell, [flag, script, name, home, helpers, qute]);
      expect(existsSync(join(helpers, "openbot-qutebrowser.desktop"))).toBe(false);
      expect(readFileSync(join(home, ".config/xfce4/helpers.rc"), "utf8")).toBe("TerminalEmulator=xfce4-terminal\n");
      writeFileSync(qute, "#!/bin/sh\nexit 0", { mode: 0o755 });
      execFileSync(shell, [flag, script, name, home, helpers, qute]);
      const helper = readFileSync(join(home, ".config/xfce4/helpers.rc"), "utf8");
      expect(helper).toContain("WebBrowser=openbot-qutebrowser");
      expect(helper).not.toContain("firefox");
      expect(readFileSync(join(helpers, "openbot-qutebrowser.desktop"), "utf8")).toContain('X-XFCE-CommandsWithParameter=qutebrowser --config /etc/qutebrowser/config.py "%s";');
      expect(readFileSync(join(home, ".local/share/applications/openbot-qutebrowser.desktop"), "utf8")).toContain("Exec=/usr/local/bin/qutebrowser --config /etc/qutebrowser/config.py %u");
      expect(readFileSync(join(home, ".config/mimeapps.list"), "utf8")).toContain("x-scheme-handler/https=openbot-qutebrowser.desktop");
      for (const entry of ["firefox.desktop", "firefox-esr.desktop"]) expect(readFileSync(join(home, ".config/autostart", entry), "utf8")).toBe("[Desktop Entry]\nHidden=true\n");
      expect(execFileSync(firefox, { encoding: "utf8" })).toBe("explicit Firefox");
      expect(readFileSync(join(profile, "cookies.sqlite"), "utf8")).toBe("private profile");
      expect(dockerfile).toContain(`FROM ${BASE_IMAGE}`);
      expect(IMAGE_LAYER_VERSION).toBe("9");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
