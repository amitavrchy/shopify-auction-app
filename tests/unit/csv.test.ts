import { describe, expect, it } from "vitest";
import { parseCsv, readCsvLots } from "../../app/lib/csv";

describe("CSV", () => {
  it("reads quotes, commas, line breaks, a byte order mark and Windows line ends", () => {
    expect(parseCsv('\uFEFFa,b\r\n"x, ""y""\nz",2\r\n\r\n')).toEqual([["a", "b"], ['x, "y"\nz', "2"]]);
  });
  it("reports every problem with its row number", () => {
    const { lots, errors } = readCsvLots(
      "title,start_price,reserve_price,buy_now_price,grader,image_url\n,5,,,,\nA,x,,,,\nB,5,4,,,\nC,5,,5,,\nD,5,,,XYZ,http://a/b.jpg\n", "USD",
    );
    expect(lots).toEqual([]);
    expect(errors.map((e) => e.row)).toEqual([2, 3, 4, 5, 6, 6]);
  });
  it("refuses unknown and missing columns, and empty files", () => {
    expect(readCsvLots("name,start_price\nA,1", "USD").errors).toHaveLength(2);
    expect(readCsvLots("", "USD").errors).toHaveLength(1);
    expect(readCsvLots("title,start_price\n", "USD").errors).toHaveLength(1);
  });
  it("reads a full row", () => {
    const { lots } = readCsvLots("title,start_price,grader,cert_number,sku\nCharizard,$1200.50,bgs,00123,CH-1", "USD");
    expect(lots[0]).toMatchObject({ startPrice: 120_050, sku: "CH-1", details: { grader: "BGS", certNumber: "00123" } });
  });
});
