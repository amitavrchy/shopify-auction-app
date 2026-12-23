import { parseDecimal } from "@card-auctions/core";
import { GRADERS } from "./auctionForm";

export const CSV_COLUMNS = [
  "title", "image_url", "start_price", "reserve_price", "buy_now_price", "grader", "grade", "cert_number",
  "condition", "year", "set_name", "card_number", "sku",
] as const;
export const MAX_CSV_ROWS = 200;

export type CsvLot = {
  title: string; imageUrl: string | null; startPrice: number; reservePrice: number | null; buyNowPrice: number | null;
  sku: string | null;
  details: Record<"grader" | "grade" | "certNumber" | "condition" | "year" | "setName" | "cardNumber", string | null>;
};
export type CsvResult = { lots: CsvLot[]; errors: { row: number; message: string }[] };

/** RFC 4180: quoted fields may hold commas, quotes and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const source = text.replace(/^\uFEFF/, "");
  const endRow = () => {
    row.push(field);
    if (row.some((f) => f.trim())) rows.push(row);
    row = [];
    field = "";
  };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (source[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") endRow();
    else if (c !== "\r") field += c;
  }
  endRow();
  return rows;
}

/** Checks every row, so a merchant sees all problems before anything is created. */
export function readCsvLots(text: string, currency: string): CsvResult {
  const [header, ...rows] = parseCsv(text);
  const errors: CsvResult["errors"] = [];
  if (!header) return { lots: [], errors: [{ row: 1, message: "The file is empty." }] };
  const names = header.map((h) => h.trim().toLowerCase());
  for (const needed of ["title", "start_price"]) {
    if (!names.includes(needed)) errors.push({ row: 1, message: `The column "${needed}" is missing.` });
  }
  for (const name of names) {
    if (name && !(CSV_COLUMNS as readonly string[]).includes(name)) {
      errors.push({ row: 1, message: `The column "${name}" is not known.` });
    }
  }
  if (errors.length) return { lots: [], errors };
  if (!rows.length) return { lots: [], errors: [{ row: 2, message: "There are no rows below the column names." }] };
  if (rows.length > MAX_CSV_ROWS) {
    return { lots: [], errors: [{ row: MAX_CSV_ROWS + 2, message: `Import at most ${MAX_CSV_ROWS} rows at a time.` }] };
  }
  const lots = rows.map((cells, index) => {
    const row = index + 2;
    const problem = (message: string) => errors.push({ row, message });
    const get = (name: (typeof CSV_COLUMNS)[number]) => (cells[names.indexOf(name)] ?? "").trim();
    const amount = (name: "start_price" | "reserve_price" | "buy_now_price") => {
      const value = get(name).replace(/^\$/, "");
      if (!value) return null;
      const minor = parseDecimal(value, currency);
      if (minor === null || minor > 2_000_000_000) problem(`${name}: "${value}" is not an amount such as 12.50.`);
      return minor;
    };
    const title = get("title");
    if (!title) problem("title is empty.");
    else if (title.length > 255) problem("title is longer than 255 characters.");
    const startPrice = amount("start_price");
    if (!get("start_price")) problem("start_price is empty.");
    const reservePrice = amount("reserve_price");
    const buyNowPrice = amount("buy_now_price");
    if (startPrice !== null && reservePrice !== null && reservePrice < startPrice) {
      problem("reserve_price is below start_price.");
    }
    if (buyNowPrice !== null && startPrice !== null && buyNowPrice <= Math.max(startPrice, reservePrice ?? 0)) {
      problem("buy_now_price must be above start_price and reserve_price.");
    }
    const imageUrl = get("image_url") || null;
    if (imageUrl && !/^https:\/\/[^\s]+$/i.test(imageUrl)) problem("image_url must start with https://");
    const graderText = get("grader");
    const grader = GRADERS.find((g) => g.toLowerCase() === graderText.toLowerCase()) ?? null;
    if (graderText && !grader) problem(`grader must be one of ${GRADERS.join(", ")}.`);
    const short = (name: Parameters<typeof get>[0]) => get(name).slice(0, 100) || null;
    return {
      title, imageUrl, startPrice: startPrice ?? 0, reservePrice, buyNowPrice, sku: short("sku"),
      details: {
        grader, grade: short("grade"), certNumber: short("cert_number"), condition: short("condition"),
        year: short("year"), setName: short("set_name"), cardNumber: short("card_number"),
      },
    };
  });
  return { lots: errors.length ? [] : lots, errors };
}
