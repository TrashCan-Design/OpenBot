import { crc32, inflateRawSync } from "node:zlib";
import sax from "sax";

function valid(condition: unknown): asserts condition {
  if (!condition) throw new Error("Unsupported or oversized document");
}
const decode = (bytes: Buffer) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const paths = new Map([
  [".docx", /^word\/document\.xml$/],
  [".pptx", /^ppt\/slides\/slide[1-9]\d*\.xml$/],
  [".xlsx", /^xl\/(?:sharedStrings|worksheets\/sheet[1-9]\d*)\.xml$/],
  ...[".odt", ".ods", ".odp"].map(extension => [extension, /^content\.xml$/] as const),
]);

function parts(archive: Buffer, pattern: RegExp) {
  const end = archive.length - 22;
  const u16 = (n: number) => archive.readUInt16LE(n);
  const u32 = (n: number) => archive.readUInt32LE(n);
  valid(end >= 0 && u32(end) === 0x06054b50 && !u16(end + 20) && !u32(end + 4));
  const count = u16(end + 10);
  let cursor = u32(end + 16);
  valid(count <= 1024 && u16(end + 8) === count && cursor + u32(end + 12) === end);
  const seen = new Set<string>();
  const files = new Map<string, string>();
  let remaining = 2 * 1024 * 1024;
  for (let i = 0; i < count; i++) {
    const c = cursor;
    const nameSize = u16(c + 28);
    cursor += 46 + nameSize + u16(c + 30) + u16(c + 32);
    valid(cursor <= end && u32(c) === 0x02014b50 && !(u16(c + 8) & 1) && (u32(c + 38) >>> 28) !== 10);
    const name = decode(archive.subarray(c + 46, c + 46 + nameSize));
    valid(!seen.has(name) && !name.startsWith("/") && !/[\\:\0]/.test(name) && !name.split("/").includes("..") && !/vbaProject|activeX/i.test(name));
    seen.add(name);
    if (!pattern.test(name)) continue;
    const header = u32(c + 42), method = u16(c + 10), size = u32(c + 24);
    const start = header + 30 + u16(header + 26) + u16(header + 28);
    const finish = start + u32(c + 20);
    valid(u32(header) === 0x04034b50 && u16(header + 8) === method && u16(header + 6) === u16(c + 8) &&
      decode(archive.subarray(header + 30, header + 30 + u16(header + 26))) === name &&
      (method === 0 || method === 8) && size > 0 && (remaining -= size) >= 0 && finish <= u32(end + 16));
    const bytes = archive.subarray(start, finish);
    const data = method === 8 ? inflateRawSync(bytes, { maxOutputLength: size }) : bytes;
    valid(data.length === size && crc32(data) === u32(c + 16));
    files.set(name, decode(data));
  }
  valid(cursor === end && files.size);
  return files;
}

function extract(xml: string, group: string, text: string[], emit: (value: string, attrs: Record<string, string>) => void) {
  valid(!/<!DOCTYPE|<!ENTITY|\0/i.test(xml));
  const options = { xmlns: false, strictEntities: true };
  const parser = sax.parser(true, options);
  let depth = 0, count = 0, capture = 0, value = "";
  let attrs: Record<string, string> | undefined;
  parser.onopentag = tag => {
    valid(++depth <= 100 && ++count <= 40000);
    if (tag.name === group) {
      valid(!attrs);
      valid(!("ns" in tag));
      attrs = tag.attributes;
      value = "";
    }
    if (attrs && text.includes(tag.name)) capture++;
  };
  parser.ontext = parser.oncdata = chunk => {
    if (capture) {
      value += chunk;
      valid(value.length <= 65536);
    }
  };
  parser.onclosetag = name => {
    if (attrs && text.includes(name)) capture--;
    if (name === group && attrs) {
      emit(value, attrs);
      attrs = undefined;
    }
    depth--;
  };
  parser.write(xml).close();
}

export function officeText(bytes: Buffer, extension: string) {
  const pattern = paths.get(extension);
  valid(pattern);
  const files = parts(bytes, pattern);
  const strings = files.get("xl/sharedStrings.xml");
  const values: string[] = [];
  if (strings) extract(strings, "si", ["t"], value => values.push(value));
  const lines: string[] = [];
  let total = 0;
  const append = (line: string) => {
    valid((total += line.length + 1) <= 65536);
    lines.push(line);
  };
  for (const name of [...files.keys()].sort((a, b) => a.localeCompare(b, "en", { numeric: true }))) {
    if (name === "xl/sharedStrings.xml") continue;
    const xml = files.get(name)!;
    if (extension === ".xlsx") {
      append(name);
      extract(xml, "c", ["v", "t"], (raw, attrs) => {
        if (!raw) return;
        const value = attrs.t === "s" ? values[Number(raw)] : raw;
        valid(value !== undefined && /^[A-Z]{1,3}[0-9]+$/.test(attrs.r!));
        append(attrs.r + " " + value);
      });
    } else {
      const prefix = extension === ".docx" ? "w" : extension === ".pptx" ? "a" : "text";
      extract(xml, prefix + ":p", [prefix === "text" ? "text:p" : prefix + ":t"], value => { if (value) append(value); });
    }
  }
  valid(lines.length && lines.join("").trim());
  return lines.join("\n");
}
