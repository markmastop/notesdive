import { createRequire } from "node:module";

// Wrap the already bundled Roboto test font in an uncompressed WOFF container.
// No network dependency or additional third-party font artifact is needed.
export function marpFontFixture(): string {
  const vfs = createRequire(import.meta.url)("pdfmake/build/vfs_fonts.js") as Record<string, string>;
  const ttf = Buffer.from(vfs["Roboto-Regular.ttf"], "base64");
  const count = ttf.readUInt16BE(4);
  const tables: Buffer[] = [];
  const header = Buffer.alloc(44 + count * 20);
  header.write("wOFF");
  ttf.copy(header, 4, 0, 4);
  header.writeUInt16BE(count, 12);
  header.writeUInt32BE(ttf.length, 16);
  let offset = header.length;
  for (let i = 0; i < count; i++) {
    const entry = 12 + i * 16;
    const start = ttf.readUInt32BE(entry + 8);
    const length = ttf.readUInt32BE(entry + 12);
    const table = Buffer.alloc(Math.ceil(length / 4) * 4);
    ttf.copy(table, 0, start, start + length);
    const dest = 44 + i * 20;
    ttf.copy(header, dest, entry, entry + 4);
    header.writeUInt32BE(offset, dest + 4);
    header.writeUInt32BE(length, dest + 8);
    header.writeUInt32BE(length, dest + 12);
    ttf.copy(header, dest + 16, entry + 4, entry + 8);
    tables.push(table);
    offset += table.length;
  }
  header.writeUInt32BE(offset, 8);
  return `data:font/woff;base64,${Buffer.concat([header, ...tables]).toString("base64")}`;
}
