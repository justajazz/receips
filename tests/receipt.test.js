import test from "node:test";
import assert from "node:assert/strict";
import { normalizeReceipt, shareDiscount, betterReading, isRealDate, expensesToRaw, findSimilar, isNoReceipt } from "../js/receipt.js";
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
const typed = (over = {}) => ({ what: "Такси", amount: 6.8, currency: "EUR", date: "2026-12-28", time: "", store: "", category: "Транспорт", subcategory: "", category_unclear: false, ...over });
const fromText = (over) => normalizeReceipt(expensesToRaw({ expenses: [typed(over)] })[0], opts);
test("a typed purchase becomes a one-line receipt with a mark", () => {
  const { receipt, mismatch } = fromText();
  assert.equal(mismatch, 0);
  assert.deepEqual([receipt.store, receipt.total, receipt.currency, receipt.check, receipt.noReceipt, receipt.categoryUnclear], ["", 6.8, "EUR", "No receipt", true, false]);
  assert.deepEqual([receipt.items.length, receipt.items[0].ru, receipt.items[0].category], [1, "Такси", "Транспорт"]);
  assert.equal(fromText({ category: "Другое", category_unclear: true }).receipt.categoryUnclear, true);
  assert.ok(isNoReceipt(fromText({ date: "" }).receipt.check));
});
test("a typed purchase without an amount is refused", () => {
  assert.throws(() => expensesToRaw({ expenses: [typed({ amount: 0 })] }), /amount/);
  assert.throws(() => expensesToRaw({ expenses: [] }));
});
test("a normal receipt has no mark and is never unclear", () => {
  const { receipt } = normalizeReceipt(raw({ category_unclear: true }), opts);
  assert.deepEqual([receipt.noReceipt, receipt.categoryUnclear], [false, false]);
});
test("the receipt of a typed purchase is found", () => {
  const saved = (over = {}) => ({ id: "t", store: "", date: "2026-12-30", total: 6.8, currency: "EUR", rate: 5.345, ron: 36.35, eur: 6.8, check: "No receipt", ...over });
  const line = (category) => [{ receiptId: "t", ru: "Такси", category }];
  const bolt = { id: "b", store: "Bolt", date: "2026-12-30", total: 30.9, currency: "RON", items: [{ category: "Транспорт" }] };
  const find = (r, category = "Транспорт") => findSimilar(bolt, { receipts: [r], items: line(category) });
  assert.deepEqual(find(saved()).map((s) => [s.id, s.name]), [["t", "Такси"]], "6.80 euro typed, 30.90 lei on the receipt");
  assert.equal(find(saved({ date: "2026-12-29" })).length, 1);
  assert.equal(find(saved({ date: "2026-12-28" })).length, 0, "two days apart");
  assert.equal(find(saved({ check: "" })).length, 0, "a real receipt is not asked about");
  assert.equal(find(saved(), "Еда").length, 0, "another category");
  assert.equal(find(saved({ store: "bolt" }), "Еда").length, 1, "the same company");
  assert.equal(find(saved({ ron: 20, total: 3.74 })).length, 0, "too far apart");
  assert.equal(find(saved({ currency: "RON", total: 30.9, ron: 30.9 }), "Другое").length, 1, "the same sum");
});
