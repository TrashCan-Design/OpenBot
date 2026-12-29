import { holdsCredential, redactSecretsInText } from "./redact.ts";

export const AGY_QUESTION_LIMIT = 2000;

export function validAgyQuestion(text: string) {
  return text.length <= AGY_QUESTION_LIMIT && !!text.trim() &&
    !/[\p{Cc}\p{Cs}]/u.test(text.replace(/[\t\r\n]/g, "")) &&
    !/<attached-(?:image|file)\b|<!--omb-citation-/i.test(text) &&
    !holdsCredential(text) && redactSecretsInText(text) === text;
}
