import { describe, expect, it } from "vitest";
import { safeHttpUrl } from "./app-links.ts";

describe("engine sign-in links", () => {
  it.each(["javascript:alert(1)", "file:///tmp/key", "data:text/html,hello", "https://name:secret@example.com/", "not a URL"])(
    "refuses %s", value => { expect(safeHttpUrl(value)).toBeNull(); },
  );

  it.each(["https://accounts.example.test/authorize?state=one", "http://127.0.0.1:4581/callback"])(
    "allows a plain web link %s", value => { expect(safeHttpUrl(value)).toBe(value); },
  );
});
