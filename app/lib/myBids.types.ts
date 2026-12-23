/** What /api/my-bids answers: ready to draw, with amounts and times already written out. */
export type Row = { id: string; title: string; text: string; link?: { label: string; href: string; main?: boolean } };
export type MyBidsPage = { notice: string | null; sections: { heading: string; rows: Row[] }[]; shopUrl: string; catalogUrl: string };
