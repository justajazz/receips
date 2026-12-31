import test from "node:test";
import assert from "node:assert/strict";
import { queryPurchases, monthReport, priceChanges, shiftMonth, commentData } from "../js/stats.js";

const row = (date, ru, ron, over = {}) => ({ date, store: "Lidl", ro: ru.toUpperCase(), ru, category: "Еда", subcategory: "Прочее", qty: 1, unit: "pcs", ron, eur: ron / 5, receiptId: date, ...over });
const items = [row("2026-11-10", "Молоко", 5), row("2026-12-01", "Молоко", 6), row("2026-12-27", "Пиво", 10, { category: "Алкоголь", subcategory: "", store: "Kaufland" })];
const data = { items, receipts: items.map((i) => ({ id: i.receiptId, date: i.date, store: i.store, ron: i.ron, eur: i.eur })) };

test("months wrap around the year", () => {
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
});
test("filters and groups", () => {
  assert.equal(queryPurchases(items, { text: "мол", group_by: "none" }).items.length, 2);
  const r = queryPurchases(items, { from: "2026-12-01", to: "2026-12-31", group_by: "category" });
  assert.deepEqual(r.groups.map((g) => [g.key, g.ron]), [["Алкоголь", 10], ["Еда", 6]]);
  assert.equal(r.total.ron, 16);
});
test("price changes compare with the previous purchase", () => {
  const [change] = priceChanges(items);
  assert.equal(change.percent, 20);
});
test("the month report", () => {
  const r = monthReport(data, "2026-12");
  assert.equal(r.total.ron, 16);
  assert.equal(r.previous.ron, 5);
  assert.equal(r.average.ron, 8);
  assert.equal(r.months.length, 6);
});
test("the comment compares the same days of last month", () => {
  assert.equal(commentData(data, ["2026-12-01"], "2026-12-05").same_days_last_month.ron, 0);
  assert.equal(commentData(data, ["2026-12-01"], "2026-12-28").same_days_last_month.ron, 5);
});
test("purchases without a receipt have no price to compare", () => {
  const rides = { items: [row("2026-12-01", "Такси", 30), row("2026-12-27", "Такси", 45)], receipts: ["2026-12-01", "2026-12-27"].map((id) => ({ id, date: id, store: "", ron: 1, eur: 1, check: "No receipt" })) };
  assert.equal(monthReport(rides, "2026-12").prices.length, 0);
  assert.equal(monthReport({ ...rides, receipts: rides.receipts.map((r) => ({ ...r, check: "" })) }, "2026-12").prices.length, 1);
});
