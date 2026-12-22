import type { SendTurnInput } from "./contracts.ts";

/** Only the current person's message can authorize sharing a screen image. */
export function screenshotWasRequested(messages: readonly { role?: string; kind?: string; text?: string }[]): boolean {
  const latest = messages.findLast(message => message.role === "user");
  if (!latest || latest.kind && latest.kind !== "text") return false;
  const request = latest.text?.trim().replace(/screen[ -]+shots?/gi, "screenshot");
  if (!request || !/\bscreenshots?\b/i.test(request)) return false;
  if (/\b(?:no|never|avoid|skip|do not|don['’]?t|without|stop)\b[^.?\n]{0,90}\bscreenshots?\b/i.test(request)) return false;
  if (/\bscreenshots?\s+(?:are |is )?(?:not (?:needed|required|necessary|wanted)|optional|discouraged)\b/i.test(request)) return false;
  if (/^(?:please\s+)?(?:a\s+)?screenshots?(?: please| of .+)?[.!?]*$/i.test(request)) return true;
  if (/\b(?:do not|don['’]?t|never|without)\s+(?:send|share|post|attach|upload)/i.test(request)) return false;
  const action = /^(?:(?:take|send|capture|give|post|attach|return|show|include|share|provide|save|grab)\s+|i (?:need|want)\s+)(?:(?:me|us|the|an?|some|your|one|another|new|fresh|full|final|desktop|page|browser|current|with|of|screen|full-page|updated)\s+){0,5}screenshots?\b/i;
  return request.split(/[.!?,;\n]|\b(?:and|then)\b/i).some(clause => {
    const command = clause.trim().replace(/^(?:(?:please|also|now|(?:can|could|will|would) you|i (?:want|need) you to)\s+)+/i, "");
    return action.test(command);
  });
}

export function turnRequestsScreenshot(turn?: SendTurnInput): boolean {
  if (!turn) return false;
  return turn.screenshotRequested ?? (!turn.recalled && !turn.transcript?.length && screenshotWasRequested([{ role: "user", text: turn.text }]));
}
