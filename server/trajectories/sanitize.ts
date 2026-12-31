import { isSecretName, redactSecrets, redactSecretsInText } from "../redact.ts";
import type { Action } from "./capture.ts";
import type { TrajectoryStorage } from "./storage.ts";

export function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

const credentials = /(?:password|passwd|passphrase|api[-_ ]?key|authorization|cookie|credential|vault|secret|pin_code|one.time.code|otp_code|securetext|access[-_ ]?token|private[-_ ]?key)/i;
const inline = /data:image\/[\w.+-]+;base64,[a-z0-9+/=_-]+|(?:iVBORw0KGgo|\/9j\/|UklGR)[A-Za-z0-9+/=]{10,}/gi;
const sensitiveText = /\b(?:Bearer|Basic)\s+[\w=+./-]+|(?:--(?:password|passwd|token|api-key)\s+)(?:"[^"\n]*"|'[^'\n]*'|\S+)|\b(?:authorization|proxy-authorization|cookie|set-cookie)\s*:\s*[^\r\n]+|(?:\b|_)(?:api[-_ ]?key|passw(?:or)?d|secret|(?:access|refresh|auth|id)?token|passphrase|vault|authorization|cookie)\b["']?\s*(?:[=:]|is\b)\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&]+)/gi;

export function cleanText(value: string) {
  return redactSecretsInText(value.replace(inline, "[image]").replace(sensitiveText, "[redacted]")
    .replace(/(https?:\/\/)[^/\s@]+:[^/\s@]*@/gi, "$1[redacted]@"));
}

export function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 32) return "[depth limit]";
  if (typeof value === "string") {
    if (/^\s*[[{]/.test(value)) {
      try { return JSON.stringify(sanitize(JSON.parse(value), depth + 1)); } catch { /* Plain text. */ }
    }
    return cleanText(value);
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return "[binary]";
  if (Array.isArray(value)) return value.map(item => sanitize(item, depth + 1));
  if (!object(value)) return typeof value === "bigint" ? String(value) : value;
  if (value.type === "Buffer" && Array.isArray(value.data)) return "[binary]";
  if (value.type === "image" || value.type === "image_url" || value.type === "input_image" || String(value.mimeType ?? value.mime).startsWith("image/")) return "[image]";
  const sensitive = [value.name, value.label, value.role, value.type, value.placeholder, value.selector, value.inputType]
    .some(hint => typeof hint === "string" && (credentials.test(hint) || isSecretName(hint))) || value.secure === true || value.isPassword === true || value.sensitive === true;
  const out = Object.create(null) as Record<string, unknown>;
  for (const [key, child] of Object.entries(value)) {
    if (/^(?:png|jpeg|webp|base64|image|screenshot|imageData|image_url|frameData)$/i.test(key)) continue;
    if (key === "__proto__") continue;
    out[cleanText(key)] = isSecretName(key) || credentials.test(key) || (sensitive && /value|text|input|content/i.test(key))
      ? "[redacted]" : sanitize(child, depth + 1);
  }
  return out;
}

export function encode(value: unknown) {
  return JSON.stringify(redactSecrets(sanitize(value)));
}

function image(value: unknown, depth = 0): Buffer | undefined {
  if (depth > 8 || !value) return;
  if (Buffer.isBuffer(value)) return value;
  if (typeof value === "string" && /^data:image\/(png|jpeg|webp);base64,/i.test(value)) return Buffer.from(value.slice(value.indexOf(",") + 1), "base64");
  if (Array.isArray(value)) {
    for (const part of value) {
      const found = image(part, depth + 1);
      if (found) return found;
    }
  } else if (object(value)) {
    const data = value.data ?? value.png ?? value.screenshot ?? value.base64;
    if (typeof data === "string" && (value.type === "image" || value.mime || value.mimeType || value.png || value.screenshot || value.base64)) {
      return Buffer.from(data.replace(/^data:image\/[^;]+;base64,/, ""), "base64");
    }
    return image(value.content ?? value.result, depth + 1) ?? image(value.structuredContent ?? value.response, depth + 1) ??
      image(value.data ?? value.image ?? value.screenshot ?? value.source ?? value.image_url ?? value.url, depth + 1);
  }
}

export function privateAction(tool: string, input: unknown, sensitive = false) {
  if (sensitive || credentials.test(tool) || /fill_login/i.test(tool)) return true;
  if (!object(input)) return false;
  return !!(input.password || input.secret || input.sensitive || input.secure || input.isPassword) ||
    [input.label, input.selector, input.name, input.type, input.inputType, input.placeholder]
      .some(hint => typeof hint === "string" && (credentials.test(hint) || isSecretName(hint)));
}

export function toolInput(tool: string, input: unknown, sensitive = false): unknown {
  if (privateAction(tool, input, sensitive)) return "[redacted]";
  if (/(?:type_text|set_value|agent_browser_(?:type|fill)|insert_text|paste_text)$/i.test(tool) && object(input)) {
    const out = { ...input };
    for (const key of ["value", "input", "text", "preview"]) if (key in out) out[key] = "[redacted]";
    return sanitize(out);
  }
  return sanitize(input);
}

export function observation(action: Action, storage: TrajectoryStorage) {
  const raw = object(action.output) ? action.output : {};
  const structured = raw.structuredContent ?? raw.structured;
  const response = object(structured) && object(structured.response) ? structured.response.data ?? structured : structured;
  const data = object(response) ? response : raw;
  const args = object(action.arguments) ? action.arguments : {};
  const sensitive = privateAction(action.tool, args, action.sensitive) || !!data.secure;
  const bytes = sensitive ? undefined : action.frame ?? image(action.output);
  const ext = bytes?.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP" ? "webp"
    : bytes?.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ? "png" : bytes?.subarray(0, 3).toString("hex") === "ffd8ff" ? "jpg" : null;
  const hash = ext && bytes ? storage.frame(bytes, ext) : null;
  const text = Array.isArray(raw.content) ? raw.content.filter(object).map(part => part.text).filter(Boolean).join("\n") : raw.text;
  const output = sensitive ? "[redacted]" : action.snapshot ?? data.snapshot ?? response ?? text ?? action.output ?? null;
  return {
    url: sensitive ? null : action.url ?? data.url ?? args.url ?? null,
    window_title: sensitive ? null : action.title ?? data.window_title ?? data.title ?? null,
    snapshot: sanitize(output), frame_sha256: hash, frame_mime: hash ? "image/" + (ext === "jpg" ? "jpeg" : ext) : null,
  };
}
