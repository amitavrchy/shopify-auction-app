import { parseDecimal } from "@card-auctions/core";
import { GRADERS } from "./auctionForm";

export const CSV_COLUMNS = [
  "title", "image_url", "start_price", "reserve_price", "buy_now_price", "grader", "grade", "cert_number",
  "condition", "year", "set_name", "card_number", "sku",
] as const;
export type CsvColumn = (typeof CSV_COLUMNS)[number];
export const MAX_CSV_ROWS = 200;

/** Column names seen in files from other places (eBay, Whatnot, TCGplayer, Shopify), best first. */
const OTHER_NAMES: Record<CsvColumn, string[]> = {
  title: ["item title", "listing title", "product title", "product name", "name", "card name"],
  image_url: ["image", "image url 1", "image 1", "item photo url", "photo url", "photo", "pic url", "picture url", "image src", "image link"],
  start_price: ["starting bid", "starting price", "start bid", "auction start price", "price", "current price", "variant price"],
  reserve_price: ["reserve", "minimum price"],
  buy_now_price: ["buy it now price", "auction buy it now price", "buy now", "bin price", "bin"],
  grader: ["professional grader", "grading company", "graded by"],
  grade: ["card grade", "grade value"],
  cert_number: ["certification number", "cert", "cert no", "certificate number"],
  condition: ["card condition", "ungraded condition", "item condition"],
  year: ["year manufactured", "season", "release year"],
  set_name: ["set", "expansion", "series"],
  card_number: ["card no", "card", "number", "collector number"],
  sku: ["custom label sku", "custom label", "variant sku", "item sku"],
};
/** "CD:Grade - (ID: 27502)" and "C:Card Number" are eBay's way of naming item facts. */
const plain = (name: string) => name.toLowerCase().replace(/\(id:[^)]*\)/g, "").replace(/^\*?\s*(cda?|c):/, "")
  .replace(/[^a-z0-9]+/g, " ").trim();

/** Which of the file's columns holds what: position, or -1 when there is none. */
export type CsvMapping = Record<CsvColumn, number>;
export function guessColumns(header: string[]): CsvMapping {
  const names = header.map(plain);
  const taken = new Set<number>();
  const mapping = {} as CsvMapping;
  for (const rounds of [(c: CsvColumn) => [plain(c)], (c: CsvColumn) => OTHER_NAMES[c]]) {
    for (const column of CSV_COLUMNS) {
      if ((mapping[column] ?? -1) >= 0) continue;
      const at = rounds(column).map((n) => names.findIndex((h, i) => h === n && !taken.has(i))).find((i) => i >= 0) ?? -1;
      mapping[column] = at;
      if (at >= 0) taken.add(at);
    }
  }
  return mapping;
}

/** Many sellers write the grade in the title: "1999 Charizard PSA 9". */
export function gradeInTitle(title: string): { grader: string; grade: string } | null {
  const match = /\b(PSA|BGS|CGC|SGC)[\s-]*(10|[1-9](?:\.5)?)(?![\d.])/i.exec(title);
  return match && { grader: match[1].toUpperCase(), grade: match[2] };
}

export type CsvLot = {
  title: string; imageUrl: string | null; startPrice: number; reservePrice: number | null; buyNowPrice: number | null;
  sku: string | null;
  details: Record<"grader" | "grade" | "certNumber" | "condition" | "year" | "setName" | "cardNumber", string | null>;
};
export type CsvResult = { lots: CsvLot[]; errors: { row: number; message: string }[]; header: string[]; mapping: CsvMapping };
export type CsvOptions = { mapping?: CsvMapping; /** For rows without a starting bid, in minor units. */ defaultStart?: number | null };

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
export function readCsvLots(text: string, currency: string, options: CsvOptions = {}): CsvResult {
  const [header = [], ...rows] = parseCsv(text);
  const errors: CsvResult["errors"] = [];
  const mapping = options.mapping ?? guessColumns(header);
  const defaultStart = options.defaultStart ?? null;
  const stop = (row: number, message: string): CsvResult => ({ lots: [], errors: [{ row, message }], header, mapping });
  if (!header.length) return stop(1, "The file is empty.");
  if (mapping.title < 0) errors.push({ row: 1, message: "Choose the column with the title." });
  if (mapping.start_price < 0 && defaultStart === null) {
    errors.push({ row: 1, message: "Choose the column with the starting bid, or enter one starting bid for all rows." });
  }
  if (errors.length) return { lots: [], errors, header, mapping };
  if (!rows.length) return stop(2, "There are no rows below the column names.");
  if (rows.length > MAX_CSV_ROWS) return stop(MAX_CSV_ROWS + 2, `Import at most ${MAX_CSV_ROWS} rows at a time.`);
  const lots = rows.map((cells, index) => {
    const row = index + 2;
    const problem = (message: string) => errors.push({ row, message });
    const get = (name: CsvColumn) => (cells[mapping[name]] ?? "").trim();
    const amount = (name: "start_price" | "reserve_price" | "buy_now_price") => {
      const value = get(name).replace(/^[A-Z]{0,3}\s?[$€£]?\s?/, "").replace(/,(?=\d{3}(\D|$))/g, "");
      if (!value) return null;
      const minor = parseDecimal(value, currency);
      if (minor === null || minor > 2_000_000_000) problem(`${name}: "${value}" is not an amount such as 12.50.`);
      return minor;
    };
    const title = get("title");
    if (!title) problem("title is empty.");
    else if (title.length > 255) problem("title is longer than 255 characters.");
    const startPrice = amount("start_price") ?? defaultStart;
    if (!get("start_price") && defaultStart === null) problem("start_price is empty.");
    const reservePrice = amount("reserve_price");
    const buyNowPrice = amount("buy_now_price");
    if (startPrice !== null && reservePrice !== null && reservePrice < startPrice) {
      problem("reserve_price is below start_price.");
    }
    if (buyNowPrice !== null && startPrice !== null && buyNowPrice <= Math.max(startPrice, reservePrice ?? 0)) {
      problem("buy_now_price must be above start_price and reserve_price.");
    }
    const imageUrl = get("image_url").split(/[|;,]\s*(?=https?:)/)[0] || null; // some files list several pictures
    if (imageUrl && !/^https:\/\/[^\s]+$/i.test(imageUrl)) problem("image_url must start with https://");
    const inTitle = get("grader") || get("grade") ? null : gradeInTitle(title);
    const graderText = get("grader") || (inTitle?.grader ?? "");
    const grader = GRADERS.find((g) => g.toLowerCase() === graderText.toLowerCase()) ?? null;
    if (graderText && !grader) problem(`grader must be one of ${GRADERS.join(", ")}.`);
    const short = (name: Parameters<typeof get>[0]) => get(name).slice(0, 100) || null;
    return {
      title, imageUrl, startPrice: startPrice ?? 0, reservePrice, buyNowPrice, sku: short("sku"),
      details: {
        grader, grade: short("grade") ?? inTitle?.grade ?? null, certNumber: short("cert_number"), condition: short("condition"),
        year: short("year"), setName: short("set_name"), cardNumber: short("card_number"),
      },
    };
  });
  return { lots: errors.length ? [] : lots, errors, header, mapping };
}
