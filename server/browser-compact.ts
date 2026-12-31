type Row = Record<string, unknown>;
const record = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);

function tree(raw: unknown): raw is Row {
  return record(raw) && (Array.isArray(raw.elements) || typeof raw.tree_markdown === "string");
}

export function windowTree(result: Row) {
  if (tree(result.structuredContent)) return result.structuredContent;
  if (Array.isArray(result.content)) for (const part of result.content) {
    if (part?.type !== "text" || typeof part.text !== "string" || !part.text.trimStart().startsWith("{")) continue;
    try {
      const parsed = JSON.parse(part.text);
      if (tree(parsed)) return parsed;
    } catch { continue; }
  }
}

export function compactWindow(result: Row) {
  if (result.isError || !Array.isArray(result.content) || result.content.length !== 1) return result;
  const part = result.content[0];
  if (part?.type !== "text" || typeof part.text !== "string" || part.text.length < 2048) return result;
  if (record(result.structuredContent) && typeof result.structuredContent.tree_markdown === "string" &&
      part.text.includes(result.structuredContent.tree_markdown) && result.structuredContent.tree_markdown.length > 1024) {
    const tree = result.structuredContent.tree_markdown;
    const levels = new Set<number>();
    for (const match of tree.matchAll(/^( +)- /gm)) levels.add(match[1]!.length);
    const ranks = new Map([...levels].sort((a, b) => a - b).map((width, i) => [width, i + 1]));
    const compact = tree.replace(/^( +)- /gm, (_, indent: string) => " ".repeat(ranks.get(indent.length)!) + "- ");
    return { ...result, content: [{ ...part, text: part.text.replace(tree, () => compact) }] };
  }
  if (!part.text.trimStart().startsWith("{")) return result;
  const raw = windowTree({ content: result.content });
  if (!raw || !Array.isArray(raw.elements) || !raw.elements.length || !raw.elements.every(record)) return result;
  const { tree_markdown, elements, ...header } = raw;
  if (typeof tree_markdown !== "string" || !tree_markdown.trim()) return result;
  const columns = new Set<string>();
  for (const element of elements) {
    for (const key of Object.keys(element)) columns.add(key);
    if (columns.size > 32) return result;
  }
  const keys = [...columns];
  const lines = [JSON.stringify(header), tree_markdown, JSON.stringify(keys)];
  for (const e of elements) {
    const fields = keys.map(k => Object.hasOwn(e, k) ? e[k] : undefined);
    while (fields.length && fields.at(-1) === undefined) fields.pop();
    lines.push(JSON.stringify(fields));
  }
  const text = lines.join("\n");
  if (text.length >= part.text.length) return result;
  return { ...result, content: [{ ...part, text }] };
}
