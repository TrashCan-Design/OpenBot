import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { composeMessage } from "../../src/lib/composer-attachments.ts";
import { saveFile } from "../attachments.ts";
import { reviewLaptopDocuments } from "./laptop-documents.ts";

it("only shares the owner's exact live selection, rechecking the bytes at claim", async () => {
  const saved = await saveFile((async function* () { yield Buffer.from("first"); })(), "draft.txt", "text/plain");
  const file = { id: "draft", kind: "file" as const, path: saved.path, name: saved.name, size: 5 };
  const raw = composeMessage("@laptop+files Read this.", [file]);
  let live = true;
  const load = reviewLaptopDocuments(raw, () => live)!;
  expect(load(raw)).toContain("first");
  expect(load(raw)).not.toContain(file.path);
  expect(load("other task")).toBeUndefined();
  expect(reviewLaptopDocuments("quoted " + raw, () => true)).toBeUndefined();
  live = false;
  expect(load(raw)).toBeUndefined();
  live = true;
  writeFileSync(file.path, "other");
  expect(load(raw)).toBeUndefined();
  writeFileSync(file.path, Buffer.from([0xff]));
  expect(() => reviewLaptopDocuments(raw, () => live)).toThrow();
});
