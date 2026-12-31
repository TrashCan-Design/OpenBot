import { crc32, deflateRawSync } from "node:zlib";
import { expect, it } from "vitest";
import { officeText } from "./office-text.ts";

function archive(entries: Record<string, string>) {
  const data: Buffer[] = [], directory: Buffer[] = [];
  for (const [key, xml] of Object.entries(entries)) {
    const name = Buffer.from(key), text = Buffer.from(xml), compressed = deflateRawSync(text);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc32(text), 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(text.length, 22);
    header.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    header.copy(record, 6, 4);
    record.writeUInt32LE(Buffer.concat(data).length, 42);
    data.push(header, name, compressed);
    directory.push(record, name);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(Buffer.concat(data).length, 16);
  return Buffer.concat([...data, ...directory, end]);
}

it("reads paragraph runs, slides and cached cells without executing formulas", () => {
  expect(officeText(archive({ "word/document.xml": '<w:p xmlns:w="w"><w:t>A &amp; </w:t><w:t>B</w:t></w:p>' }), ".docx")).toBe("A & B");
  expect(officeText(archive({ "ppt/slides/slide1.xml": '<a:p xmlns:a="a"><a:t>Slide</a:t></a:p>' }), ".pptx")).toBe("Slide");
  for (const ext of [".odt", ".odp", ".ods"]) expect(officeText(archive({ "content.xml": '<text:p xmlns:text="text">Open</text:p>' }), ext)).toBe("Open");
  expect(officeText(archive({ "xl/sharedStrings.xml": "<sst><si><t>Net</t></si></sst>",
    "xl/worksheets/sheet1.xml": '<row><c r="A1" t="s"><v>0</v></c><c r="B1"><f>ignored</f><v>42</v></c></row>' }), ".xlsx"))
    .toBe("xl/worksheets/sheet1.xml\nA1 Net\nB1 42");
});

it("rejects unsafe paths, entities, wrong checksums and excessive decompression", () => {
  const part = "word/document.xml";
  for (const contents of [{ [part]: "<!DOCTYPE doc><doc/>" }, { [part]: "a".repeat(3_000_000) },
    { [part]: "<w:p><w:t>Text</w:t></w:p>", "../other": "data" }]) {
    expect(() => officeText(archive(contents as Record<string, string>), ".docx")).toThrow();
  }
  const bytes = archive({ [part]: "<w:p><w:t>Text</w:t></w:p>" });
  bytes.writeUInt32LE(0, bytes.length - 22 - part.length - 46 + 16);
  expect(() => officeText(bytes, ".docx")).toThrow();
});
