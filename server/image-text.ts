const encodedImage = /(?:data:image\/[a-z0-9.+-]{1,48};base64,[a-z0-9+/=]+|(?:iVBORw0KGgo|\/9j\/|R0lGOD[dl]h|UklGR[a-z0-9+/]{6}XRUJQ)[a-z0-9+/]{180,}={0,2})/gi;

export function imageSafeText(text: string, detected?: () => void) {
  if (text.length < 16 || !/data:image\/|iVBOR|\/9j\/|R0lGOD|UklGR/i.test(text)) return text;
  return text.replace(encodedImage, () => {
    detected?.();
    return "[inline image omitted from text]";
  });
}

export function cleanToolText(value: unknown, detected?: () => void, depth = 0): unknown {
  if (typeof value === "string") return imageSafeText(value, detected);
  if (!value || typeof value !== "object" || depth > 24) return value;
  let copy: Record<string, unknown> | undefined;
  for (const [key, item] of Object.entries(value)) {
    const child = cleanToolText(item, detected, depth + 1);
    if (child !== item) {
      copy ??= (Array.isArray(value) ? value.slice() : { ...value }) as Record<string, unknown>;
      Object.defineProperty(copy, key, { value: child, enumerable: true, configurable: true, writable: true });
    }
  }
  return copy ?? value;
}

export function cleanImageTextBlocks(content: unknown[], detected?: () => void) {
  return content.map(part => {
    if (!part || typeof part !== "object" || !("type" in part) || part.type !== "text" || !("text" in part) || typeof part.text !== "string") return part;
    const text = imageSafeText(part.text, detected);
    return text === part.text ? part : { ...part, text };
  });
}
