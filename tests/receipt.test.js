import test from "node:test";
import assert from "node:assert/strict";
import { normalizeReceipt, shareDiscount, betterReading, isRealDate } from "../js/receipt.js";
import { DEFAULT_CATEGORIES } from "../js/prompt.js";

const opts = { id: "r1", today: "2026-12-28", categories: DEFAULT_CATEGORIES };
const item = (over) => ({ name_original: "LAPTE", name_ru: "Молоко", quantity: 1, unit: "pcs", unit_price: 10, discount: 0, amount: 10, category: "Еда", subcategory: "Молочное и яйца", ...over });
const raw = (over) => ({ store: "Lidl", address: "", date: "2026-12-27", time: "10:05", receipt_no: "0012", currency: "RON", items: [item(), item({ amount: 5, category: "Алкоголь", subcategory: "Прочее" })], receipt_discount: 0, total: 15, ...over });

test("a matching receipt has no note", () => {
  const { receipt, mismatch } = normalizeReceipt(raw(), opts);
  assert.equal(mismatch, 0);
  assert.equal(receipt.check, "");
  assert.equal(receipt.items[1].subcategory, "", "a subcategory of another category is dropped");
});
test("a mismatch is noted", () => {
  const { receipt, mismatch } = normalizeReceipt(raw({ total: 20 }), opts);
  assert.equal(mismatch, 5);
  assert.match(receipt.check, /15\.00.*20\.00/);
});
test("a five-cent rounding difference is accepted", () => assert.equal(normalizeReceipt(raw({ total: 15.05 }), opts).mismatch, 0));
test("a receipt discount is shared and still adds up", () => {
  assert.deepEqual(shareDiscount([10, 10, 10], 1).reduce((a, b) => a + b, 0).toFixed(2), "29.00");
  const { receipt, mismatch } = normalizeReceipt(raw({ receipt_discount: 3, total: 12 }), opts);
  assert.equal(mismatch, 0);
  assert.deepEqual(receipt.items.map((i) => i.amount), [8, 4]);
});
test("a missing, future or old date becomes today with a note", () => {
  for (const date of ["", "2027-03-01", "2019-01-01", "2026-02-31"]) {
    const { receipt } = normalizeReceipt(raw({ date }), opts);
    assert.equal(receipt.date, "2026-12-28");
    assert.match(receipt.check, /today/);
  }
  assert.equal(isRealDate("2026-02-31"), false);
});
test("an unknown category becomes Другое", () => assert.equal(normalizeReceipt(raw({ items: [item({ category: "X" })], total: 10 }), opts).receipt.items[0].category, "Другое"));
test("a returned deposit stays negative", () => assert.equal(normalizeReceipt(raw({ items: [item(), item({ amount: -1 })], total: 9 }), opts).mismatch, 0));
test("the better reading wins", () => {
  assert.equal(betterReading([{ mismatch: 5 }], [{ mismatch: 0, n: 2 }])[0].n, 2);
  assert.equal(betterReading([{ mismatch: 5, n: 1 }], [])[0].n, 1);
});
