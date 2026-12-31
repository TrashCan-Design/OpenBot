import { expect, it, vi } from "vitest";
import { browserEvidence } from "./browser-evidence.ts";
import { approvedUpload } from "./browser-upload.ts";

const container = "d".repeat(64);
it("discards a hover URL on another host and keeps the selected labels off the command line", async () => {
  const run = vi.fn(async (_args: string[]) => ({ stdout: JSON.stringify({ url: "https://jobs.example/42", texts: ["owner"], fields: [] }), stderr: "" }));
  const inspect = (host: string) => browserEvidence("desktop", container, 112, "[https://" + host + "] Job",
    ["Full name"], ["owner"], run);
  expect((await inspect("other.example")).url).toBeUndefined();
  expect((await inspect("jobs.example")).url).toBe("https://jobs.example/42");
  expect(JSON.stringify(run.mock.calls[0]![0])).not.toContain("Full name");
});
it("rejects paths outside the private upload folder before contacting the desktop", async () => {
  const run = vi.fn(async () => ({ stdout: "approved", stderr: "" }));
  await expect(approvedUpload("desktop", container, "../file.pdf", container, run)).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  await expect(approvedUpload("desktop", container, "CV.pdf", container, run)).resolves.toBe("/home/cua/OpenBot-uploads/CV.pdf");
});
