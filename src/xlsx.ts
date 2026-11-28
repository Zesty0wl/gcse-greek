// Minimal .xlsx reader: the cell text of a workbook's first sheet, by row and column.
// An .xlsx is a zip of XML files; this reads the zip directory, inflates the two parts
// it needs with DecompressionStream, and pulls the cell values out of the XML.

const u16 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u32 = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The files in a zip archive, decompressed on demand. */
function readZip(zip: Uint8Array): Map<string, () => Promise<Uint8Array>> {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (u32(zip, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Not a spreadsheet (.xlsx) file");
  const files = new Map<string, () => Promise<Uint8Array>>();
  let p = u32(zip, eocd + 16);
  for (let n = u16(zip, eocd + 10); n > 0; n--) {
    if (u32(zip, p) !== 0x02014b50) throw new Error("Damaged spreadsheet file");
    const method = u16(zip, p + 10);
    const size = u32(zip, p + 20);
    const nameLen = u16(zip, p + 28);
    const local = u32(zip, p + 42);
    const name = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + u16(zip, p + 30) + u16(zip, p + 32);
    files.set(name, async () => {
      const start = local + 30 + u16(zip, local + 26) + u16(zip, local + 28);
      const raw = zip.subarray(start, start + size);
      if (method === 0) return raw;
      if (method === 8) return inflate(raw);
      throw new Error("Unsupported spreadsheet compression");
    });
  }
  return files;
}

const unescapeXml = (s: string) =>
  s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
      : ({ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()]);

/** All text runs inside an element (shared strings and inline strings can be split into styled runs). */
const textOf = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1])).join("");

/** Column letters to a 0-based index: A -> 0, B -> 1, AA -> 26. */
const colIndex = (ref: string) => [...ref.replace(/\d+/g, "")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

export interface Sheet {
  /** Cell text by 1-based row number; each row is a 0-based array of columns. */
  rows: Map<number, string[]>;
}

export async function readFirstSheet(file: Uint8Array): Promise<Sheet> {
  const zip = readZip(file);
  const text = async (name: string) => {
    const get = zip.get(name);
    return get ? new TextDecoder().decode(await get()) : null;
  };
  // The first sheet listed in the workbook, via its relationship id.
  const workbook = (await text("xl/workbook.xml")) ?? "";
  const rels = (await text("xl/_rels/workbook.xml.rels")) ?? "";
  const rid = workbook.match(/<sheet\b[^>]*\br:id="([^"]+)"/)?.[1];
  const target = rid && rels.match(new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*Target="([^"]+)"`))?.[1];
  const sheetPath = target ? (target.startsWith("/") ? target.slice(1) : `xl/${target}`) : "xl/worksheets/sheet1.xml";
  const sheetXml = await text(sheetPath);
  if (!sheetXml) throw new Error("The spreadsheet has no worksheet");
  const shared = [...((await text("xl/sharedStrings.xml")) ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));

  const rows = new Map<number, string[]>();
  for (const row of sheetXml.matchAll(/<row\b[^>]*\br="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const c of row[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1];
      const body = c[2] ?? "";
      const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1];
      const type = attrs.match(/\bt="([^"]+)"/)?.[1];
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      const value = type === "s" ? shared[Number(v)] ?? "" : type === "inlineStr" ? textOf(body) : v !== undefined ? unescapeXml(v) : "";
      if (ref) cells[colIndex(ref)] = value;
    }
    rows.set(Number(row[1]), Array.from(cells, (x) => x ?? ""));
  }
  return { rows };
}
