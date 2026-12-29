import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { WORKER_IMAGE_BYTES, type WorkerImage } from "../../shared/execution-worker.ts";
import type { TurnImageInput } from "../contracts.ts";
import { readStoredAttachment, storedAttachment } from "../attachment-containment.ts";
import { chatImage } from "../drivers/chat-images.ts";

export function laptopImages(root: string, images: TurnImageInput[]) {
  if (images.length < 1 || images.length > 4) return;
  let remaining = WORKER_IMAGE_BYTES;
  const files: Array<{ image: TurnImageInput; info: BigIntStats; digest: string }> = [];
  for (const image of images) {
    const info = storedAttachment(root, image.path, remaining);
    if (!info || !image.bytes || Number(info.size) !== image.bytes) return;
    const bytes = readStoredAttachment(root, image.path, image.bytes);
    const current = storedAttachment(root, image.path, image.bytes);
    if (!bytes || bytes.length !== image.bytes || !current || current.dev !== info.dev || current.ino !== info.ino ||
        current.mtimeNs !== info.mtimeNs || current.ctimeNs !== info.ctimeNs) return;
    remaining -= image.bytes;
    files.push({ image: { ...image }, info, digest: createHash("sha256").update(bytes).digest("hex") });
  }
  return (): WorkerImage[] | undefined => {
    const result: WorkerImage[] = [];
    for (const { image, info, digest } of files) {
      const bytes = readStoredAttachment(root, image.path, image.bytes);
      const current = storedAttachment(root, image.path, image.bytes);
      if (!bytes || bytes.length !== image.bytes || !current || current.dev !== info.dev || current.ino !== info.ino ||
          current.mtimeNs !== info.mtimeNs || current.ctimeNs !== info.ctimeNs ||
          createHash("sha256").update(bytes).digest("hex") !== digest) return;
      const item = { mimeType: image.mime, data: bytes.toString("base64") };
      try { chatImage(item); } catch { return; }
      result.push(item);
    }
    return result;
  };
}
