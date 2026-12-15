import { describe, expect, it } from "vitest";
import { belgradeDate, parseQr } from "./qr";

/** Builds verification data the way a fiscal device lays it out. */
function makeVl(opts: { amount: number; ms: number; invoiceType?: number; transactionType?: number; totalCounter?: number }) {
  const bytes = new Uint8Array(43 + 1 + 256 + 256 + 16);
  const view = new DataView(bytes.buffer);
  bytes[0] = 3;
  bytes.set(new TextEncoder().encode("AB12CD34"), 1);
  bytes.set(new TextEncoder().encode("EF56GH78"), 9);
  view.setUint32(17, opts.totalCounter ?? 4321, true);
  view.setUint32(21, 1234, true);
  view.setBigUint64(25, BigInt(Math.round(opts.amount * 10000)), true);
  view.setBigUint64(33, BigInt(opts.ms), true);
  bytes[41] = opts.invoiceType ?? 0;
  bytes[42] = opts.transactionType ?? 0;
  bytes[43] = 0; // no buyer ID
  return btoa(String.fromCharCode(...bytes));
}

describe("fiscal receipt QR", () => {
  const ms = Date.UTC(2026, 11, 14, 23, 30); // 00:30 on Dec 15 in Belgrade

  it("reads the total, date and receipt number offline", () => {
    const vl = makeVl({ amount: 1234.56, ms });
    const r = parseQr(`https://suf.purs.gov.rs/v/?vl=${encodeURIComponent(vl)}`);
    expect(r.kind).toBe("fiscal");
    if (r.kind !== "fiscal") return;
    expect(r.total).toBe(1234.56);
    expect(r.date).toBe("2026-12-15");
    expect(r.receiptNumber).toBe("AB12CD34-EF56GH78-4321");
    expect(r.invoiceType).toBe(0);
    expect(r.transactionType).toBe(0);
  });

  it("keeps base64 plus signs that a QR leaves unescaped", () => {
    // Find data whose base64 has a "+" in it, and put it in the link raw.
    let vl = "";
    for (let a = 100; !vl.includes("+"); a++) vl = makeVl({ amount: a, ms });
    const r = parseQr(`https://suf.purs.gov.rs/v/?vl=${vl}`);
    expect(r.kind).toBe("fiscal");
  });

  it("marks refunds and copies", () => {
    const vl = makeVl({ amount: 500, ms, invoiceType: 2, transactionType: 1 });
    const r = parseQr(`https://suf.purs.gov.rs/v/?vl=${encodeURIComponent(vl)}`);
    expect(r.kind === "fiscal" && [r.invoiceType, r.transactionType]).toEqual([2, 1]);
  });

  it("leaves out a date that can't be right", () => {
    const vl = makeVl({ amount: 500, ms: Date.UTC(1999, 0, 1) });
    const r = parseQr(`https://suf.purs.gov.rs/v/?vl=${encodeURIComponent(vl)}`);
    expect(r.kind === "fiscal" && r.date).toBeNull();
  });

  it("treats other sites with a vl parameter as plain links", () => {
    const vl = makeVl({ amount: 500, ms });
    expect(parseQr(`https://suf.purs.gov.rs.example.com/v/?vl=${vl}`).kind).toBe("url");
    expect(parseQr(`http://suf.purs.gov.rs/v/?vl=${vl}`).kind).toBe("url");
  });

  it("treats a tax office link with broken data as a plain link", () => {
    expect(parseQr("https://suf.purs.gov.rs/v/?vl=notbase64!!").kind).toBe("url");
  });
});

describe("IPS payment slip QR", () => {
  it("reads payee, amount and purpose", () => {
    const r = parseQr("K:PR|V:01|C:1|R:845000000040484987|N:JP EPS BEOGRAD\r\nBALKANSKA 13|I:RSD3596,13|SF:189|S:UPLATA PO RAČUNU ZA EL. ENERGIJU|RO:97163220000111111111000");
    expect(r).toEqual({
      kind: "ips",
      payee: "JP EPS BEOGRAD",
      amount: 3596.13,
      purpose: "UPLATA PO RAČUNU ZA EL. ENERGIJU",
      account: "845000000040484987",
    });
  });

  it("leaves the amount empty when the slip has none", () => {
    const r = parseQr("K:PR|V:01|C:1|R:845000000040484987|N:Infostan|I:RSD|SF:189|S:Racun");
    expect(r.kind === "ips" && r.amount).toBeNull();
  });
});

describe("other codes", () => {
  it("shows web links as links", () => {
    expect(parseQr("https://example.com/menu")).toEqual({ kind: "url", url: "https://example.com/menu" });
  });
  it("shows anything else as text", () => {
    expect(parseQr("  WIFI:S:Home;T:WPA;P:secret;;  ")).toEqual({ kind: "text", text: "WIFI:S:Home;T:WPA;P:secret;;" });
  });
});

describe("belgradeDate", () => {
  it("uses Serbian time, summer and winter", () => {
    expect(belgradeDate(Date.UTC(2026, 6, 1, 22, 30))).toBe("2026-07-02");
    expect(belgradeDate(Date.UTC(2026, 0, 1, 22, 30))).toBe("2026-01-01");
  });
});
