import type { ComputerHelpRef } from "../../shared/wire";
import { activeNativeDesktopViewer } from "@/lib/remote-desktop";
import { api } from "@/state/store";

export async function answerSignIn(ref: Pick<ComputerHelpRef, "botId" | "threadId" | "messageId" | "place">, answer: "done" | "cancel"): Promise<void> {
  const capture = ref.place === "vm" || ref.place === "cloud" ? activeNativeDesktopViewer(ref.botId, ref.threadId) : undefined;
  await capture?.handle.close();
  await api(`/api/bots/${encodeURIComponent(ref.botId)}/sign-in-cards/${encodeURIComponent(ref.messageId)}/${answer}`, {
    method: "POST",
    body: JSON.stringify({ threadId: ref.threadId }),
  });
}

export function signInHostIsHere(): boolean {
  return Boolean(window.ogb) && window.ogb?.remoteClient?.active !== true;
}
