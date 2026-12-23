import { describe, expect, it } from "vitest";
import { gradeInTitle, guessColumns, parseCsv, readCsvLots } from "../../app/lib/csv";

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
  it("refuses missing columns and empty files", () => {
    expect(readCsvLots("thing,other\nA,1", "USD").errors).toHaveLength(2);
    expect(readCsvLots("", "USD").errors).toHaveLength(1);
    expect(readCsvLots("title,start_price\n", "USD").errors).toHaveLength(1);
  });
  it("matches the columns of files from other marketplaces", () => {
    const names = (header: string[]) => Object.fromEntries(Object.entries(guessColumns(header)).filter(([, i]) => i >= 0).map(([k, i]) => [k, header[i]]));
    expect(names(["Item number", "Title", "Custom label (SKU)", "Start price", "Reserve price", "Current price", "CD:Grade - (ID: 27502)", "C:Card Number"])).toEqual({
      title: "Title", sku: "Custom label (SKU)", start_price: "Start price", reserve_price: "Reserve price", grade: "CD:Grade - (ID: 27502)", card_number: "C:Card Number",
    });
    expect(names(["Category", "Title", "Price", "Condition", "SKU", "Image URL 1", "Image URL 2"])).toEqual({
      title: "Title", start_price: "Price", condition: "Condition", sku: "SKU", image_url: "Image URL 1",
    });
  });
  it("uses the merchant's own match, one starting bid for all, and the grade in the title", () => {
    const text = 'What,Money,Pics\n"Charizard PSA 9.5","US $1,234.50",https://a/1.jpg|https://a/2.jpg\n';
    const mapping = { ...guessColumns([]), title: 0, buy_now_price: 1, image_url: 2 };
    const { lots, errors } = readCsvLots(text, "USD", { mapping, defaultStart: 100 });
    expect(errors).toEqual([]);
    expect(lots[0]).toMatchObject({ startPrice: 100, buyNowPrice: 123_450, imageUrl: "https://a/1.jpg", details: { grader: "PSA", grade: "9.5" } });
    expect(gradeInTitle("PSA 100 pack")).toBeNull();
    expect(gradeInTitle("Lot of 10 cards")).toBeNull();
  });
  it("reads a full row", () => {
    const { lots } = readCsvLots("title,start_price,grader,cert_number,sku\nCharizard,$1200.50,bgs,00123,CH-1", "USD");
    expect(lots[0]).toMatchObject({ startPrice: 120_050, sku: "CH-1", details: { grader: "BGS", certNumber: "00123" } });
  });
});
