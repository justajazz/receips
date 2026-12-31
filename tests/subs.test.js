import test from "node:test";
import assert from "node:assert/strict";
import { addPeriod, updateSub, findCharge, hasTwin, otherServices, paidExpense, subsReport, perMonth } from "../js/subs.js";
import { normalizeReceipt, expensesToRaw, findSimilar } from "../js/receipt.js";
import { processReceipts, needsPeriod } from "../js/pipeline.js";
import { monthReport } from "../js/stats.js";
import { renderEntry, renderSubs, renderSubsLine } from "../js/render.js";
import { DEFAULT_CATEGORIES } from "../js/prompt.js";

const opts = { id: "r-1", today: "2027-01-10", categories: DEFAULT_CATEGORIES };
const typed = (over = {}) => ({ what: "Adobe", amount: 60, currency: "EUR", date: "2027-01-10", time: "", store: "", category: "Подписки", subcategory: "Сервисы и программы",
  category_unclear: false, service: "Adobe", period: "monthly", next_charge: "", announced: false, ...over });
const data = (over, id = "r-1") => normalizeReceipt(expensesToRaw({ expenses: [typed(over)] })[0], { ...opts, id }).receipt;
const sub = (over = {}) => ({ id: "s1", service: "Adobe", group: "Сервисы и программы", amount: 60, currency: "EUR", period: "monthly", next: "2027-01-10", status: "active", last: "2026-12-10", previous: 0, ron: 321, eur: 60, ...over });

test("periods keep the day or take the last day of the month", () => {
  assert.equal(addPeriod("2027-01-31", "monthly"), "2027-02-28");
  assert.equal(addPeriod("2026-12-15", "monthly"), "2027-01-15");
  assert.equal(addPeriod("2026-11-30", "quarterly"), "2027-02-28");
  assert.equal(addPeriod("2028-02-29", "yearly"), "2029-02-28");
});
test("a charge creates a subscription", () => {
  const { sub: s, before } = updateSub(data(), []);
  assert.equal(before, null);
  assert.deepEqual([s.id, s.service, s.next, s.last, s.status, s.previous], ["sub-r-1", "Adobe", "2027-02-10", "2027-01-10", "active", 0]);
});
test("the next charge updates the price and the date, also of a cancelled one", () => {
  const { sub: s } = updateSub(data({ service: "ADOBE.", amount: 66, period: "unclear" }), [sub({ status: "cancelled" })]);
  assert.deepEqual([s.id, s.service, s.amount, s.previous, s.period, s.next, s.status], ["s1", "Adobe", 66, 60, "monthly", "2027-02-10", "active"]);
  assert.equal(updateSub(data({ amount: 66 }), [sub({ amount: 66, previous: 60 })]).sub.previous, 60);
  assert.equal(updateSub(data({ amount: 300, currency: "RON" }), [sub()]).sub.previous, 0, "another currency is not a new price");
});
test("an old receipt does not move the dates back", () => {
  assert.equal(updateSub(data({ date: "2026-11-10" }), [sub()]).sub, null);
});
test("an unknown period is asked, a stated next date answers it", () => {
  assert.equal(updateSub(data({ period: "unclear" }), []).unclear, true);
  assert.equal(data({ period: "unclear", next_charge: "2028-01-10" }).sub.period, "yearly");
  assert.equal(data({ period: "once" }).sub, null);
  assert.equal(data({ category: "Еда", period: "monthly" }).sub, null);
});
test("a coming charge goes to the list without an expense", async () => {
  const saved = [];
  const deps = { store: async () => {}, today: () => "2027-01-10", save: async () => { saved.push(1); }, subscribe: async (d) => { const c = updateSub(d, []); c.sub = { ...c.sub, ron: 321, eur: 60 }; return c; }, comment: async () => "no" };
  const entry = { id: "e", receipts: [{ data: data({ announced: true, next_charge: "2027-01-20" }), result: null, typed: true }] };
  await processReceipts(entry, deps);
  const [item] = entry.receipts;
  assert.deepEqual([entry.status, saved.length, item.result.status, item.result.ron, item.listed, entry.comment], ["done", 0, "listed", 321, true, undefined]);
  const { sub: s } = updateSub(item.data, [sub()]);
  assert.deepEqual([s.next, s.last], ["2027-01-20", "2026-12-10"]);
  assert.throws(() => expensesToRaw({ expenses: [typed({ announced: true, category: "Транспорт" })] }));
  assert.equal(normalizeReceipt({ announced: true, total: 5, items: [{ name_ru: "x", amount: 5, category: "Еда" }] }, opts).receipt.items.length, 0);
});
test("a lost connection between the expense and the list does not save the expense twice", async () => {
  let down = true;
  let saves = 0;
  const deps = { store: async () => {}, save: async (d) => { saves += 1; return { status: "saved", receipt: { id: d.id, ron: 1, eur: 1 } }; }, comment: async () => "c",
    subscribe: async (d) => { if (down) throw Object.assign(new TypeError("net")); return updateSub(d, []); } };
  const entry = { id: "e", quiet: true, receipts: [{ data: data(), result: null, typed: true }] };
  await processReceipts(entry, deps);
  assert.equal(entry.status, "waiting");
  down = false;
  await processReceipts(entry, deps);
  assert.deepEqual([entry.status, saves, entry.receipts[0].listed, entry.comment], ["done", 1, true, undefined]);
});
test("the card asks for the period", async () => {
  const deps = { store: async () => {}, save: async (d) => ({ status: "saved", receipt: { id: d.id, ron: 1, eur: 1 } }), comment: async () => "c", subscribe: async (d) => updateSub(d, []) };
  const entry = { id: "e", kind: "question", question: "Adobe 60", receipts: [{ data: data({ period: "unclear" }), result: null, typed: true }] };
  await processReceipts(entry, deps);
  assert.ok(needsPeriod(entry.receipts[0]));
  assert.ok(renderEntry(entry, []).includes('data-action="period"'));
});
test("two services with the same price on one day are different purchases", () => {
  const claude = data({ service: "Claude", store: "Claude", amount: 20 });
  const receipts = [{ id: "gpt", store: "ChatGPT", date: "2027-01-10", currency: "EUR", total: 20, ron: 107, eur: 20, rate: 5.35, check: "No receipt" }, { id: "c", store: "claude", date: "2027-01-10", currency: "EUR", total: 20, ron: 107, eur: 20, check: "" }];
  assert.deepEqual(otherServices(claude, receipts), ["gpt"]);
  assert.deepEqual(otherServices({ ...claude, items: [{ category: "Еда" }] }, receipts), []);
  const near = { receipts: [{ ...receipts[0], total: 21, ron: 112 }], items: [{ receiptId: "gpt", category: "Подписки", ru: "ChatGPT" }] };
  assert.equal(findSimilar(claude, near).length, 0);
});
test("Paid makes the same expense and moves the date on", () => {
  const raw = expensesToRaw(paidExpense(sub({ next: "2027-01-08" })))[0];
  const { receipt } = normalizeReceipt(raw, opts);
  assert.deepEqual([receipt.date, receipt.total, receipt.items[0].category, receipt.items[0].subcategory], ["2027-01-08", 60, "Подписки", "Сервисы и программы"]);
  assert.equal(updateSub(receipt, [sub({ next: "2027-01-08" })]).sub.next, "2027-02-08");
  assert.equal(expensesToRaw(paidExpense(sub({ group: "Донаты" })))[0].items[0].category, "Донаты");
});
const items = [
  { date: "2027-01-02", category: "Подписки", subcategory: "Пополнения API", ron: 50, eur: 10, receiptId: "a", ru: "API", ro: "API", store: "Anthropic", qty: 1, unit: "pcs" },
  { date: "2027-01-03", category: "Донаты", subcategory: "", ron: 25, eur: 5, receiptId: "b", ru: "Донат", ro: "Донат", store: "", qty: 1, unit: "pcs" },
  { date: "2026-12-03", category: "Донаты", subcategory: "", ron: 25, eur: 5, receiptId: "c", ru: "Донат", ro: "Донат", store: "", qty: 1, unit: "pcs" },
];
const list = [sub({ next: "2027-01-08" }), sub({ id: "s2", service: "Domain", group: "Хостинг и домены", period: "yearly", ron: 120, eur: 24, next: "2027-02-01" }),
  sub({ id: "s3", service: "Patreon", group: "Донаты", ron: 27, eur: 5, next: "2027-03-20" }), sub({ id: "s4", status: "cancelled" })];
test("the page: sums, due dates, donations apart", () => {
  const r = subsReport({ subscriptions: list, items }, "2027-01-10");
  assert.deepEqual([r.count, r.month, r.year, r.donations], [3, { ron: 331, eur: 62 }, { ron: 3972, eur: 744 }, { ron: 27, eur: 5 }]);
  assert.deepEqual([r.overdue.map((s) => s.id), r.soon.map((s) => s.id), r.cancelled.length], [["s1"], ["s2"], 1]);
  assert.deepEqual([r.charged.month.ron, r.topUps.month.ron, r.given.month.ron, r.given.year.ron], [75, 50, 25, 25]);
  assert.equal(r.groups.at(-1).name, "Донаты");
  assert.equal(perMonth(list[1]).ron, 10);
  const html = renderSubs(r, "ron") + renderSubsLine(r);
  assert.ok(html.includes('data-action="sub-paid"') && html.includes("1 to confirm") && !html.includes("undefined") && !html.includes("NaN"));
  assert.ok(renderSubs(subsReport({ items: [] }, "2027-01-10"), "eur").includes("No subscriptions yet"));
  const evil = renderSubs(subsReport({ items: [], subscriptions: [sub({ service: "<img>", group: "<b>x", id: '"x' })] }, "2027-01-10"), "ron");
  assert.ok(!evil.includes("<img>") && !evil.includes("<b>x"));
});
test("subscriptions are in the common statistics, but not under Food and not in price changes", () => {
  const all = [...items, { ...items[0], date: "2026-12-02", ron: 40, receiptId: "d" }];
  const r = monthReport({ items: all, receipts: all.map((i) => ({ id: i.receiptId, date: i.date, ron: i.ron, eur: i.eur, check: "" })) }, "2027-01");
  assert.deepEqual([r.total.ron, r.categories.map((c) => c.key), r.subcategories, r.prices], [75, ["Подписки", "Донаты"], [], []]);
});

// ---------- a billing page with past payments ----------
const claude = (date, over = {}, id = `b-${date}`) => normalizeReceipt(expensesToRaw({ expenses: [typed({ what: "Claude", service: "Claude", store: "Claude", amount: 22.14, date, ...over })] })[0], { ...opts, today: "2026-12-31", id }).receipt;
const row = (d, id = d.id) => ({ id, store: d.store, date: d.date, currency: d.currency, total: d.total, ron: d.total * 5.35, eur: d.total, rate: 5.35, check: "No receipt" });
const book = () => {
  const subs = [];
  const receipts = [];
  return { subs, receipts, store: async () => {}, comment: async () => "c", similar: async (d) => findSimilar(d, { receipts, items: receipts.map((r) => ({ receiptId: r.id, category: "Подписки", ru: r.store })) }),
    save: async (d) => { const same = receipts.find((r) => r.date === d.date && r.total === d.total); if (same) return { status: "duplicate", receipt: same }; receipts.push(row(d)); return { status: "saved", receipt: row(d) }; },
    subscribe: async (d) => { const c = updateSub(d, subs); if (c.sub) subs.splice(0, 9, ...subs.filter((s) => s.id !== c.sub.id), c.sub); return c; } };
};
const page = () => ({ id: "p", receipts: [claude("2026-12-26", { period: "unclear" }), claude("2026-12-13", { amount: 6.15, period: "unclear" }), claude("2026-11-26"), claude("2026-10-26")].map((data) => ({ data, result: null })) });

test("a billing page: the latest payment is the last charge, a different sum is asked", async () => {
  const b = book();
  const entry = page();
  await processReceipts(entry, b);
  assert.deepEqual([b.subs.length, b.subs[0].last, b.subs[0].next, b.subs[0].amount, b.subs[0].previous], [1, "2026-12-26", "2027-01-26", 22.14, 0]);
  assert.deepEqual(entry.receipts.map((i) => needsPeriod(i)), [false, true, false, false]);
  const again = { ...page(), id: "q" };
  again.receipts.forEach((i, n) => { i.data.id = `q-${n}`; });
  await processReceipts(again, b);
  assert.deepEqual([again.receipts.map((i) => i.result?.status), b.receipts.length, b.subs[0].next], [["duplicate", "duplicate", "duplicate", "duplicate"], 4, "2027-01-26"]);
});
test("Paid finds the payment that is already saved", () => {
  const s = sub({ service: "Claude", amount: 22.14, last: "2026-11-26", next: "2026-12-26" });
  assert.equal(findCharge(s, [row(claude("2026-11-26")), row(claude("2026-12-13", { amount: 6.15 })), row(claude("2026-12-27"))]).date, "2026-12-27");
  assert.equal(findCharge(s, [row(claude("2026-11-26")), row(claude("2026-12-13", { amount: 6.15 }))]), null);
});
test("deleting one of two equal payments leaves the dates", () => {
  const d = claude("2026-12-26");
  assert.equal(hasTwin(d, d.id, [row(d), row(d, "paid")]), true);
  assert.equal(hasTwin(d, d.id, [row(d), row(claude("2026-11-26"))]), false);
});
test("a payment some days off the confirmed date is a question, not a second expense", () => {
  const items = [{ receiptId: "paid", category: "Подписки", ru: "Claude" }];
  assert.equal(findSimilar(claude("2026-12-29"), { receipts: [row(claude("2026-12-26"), "paid")], items }).length, 1);
  assert.equal(findSimilar(claude("2026-12-26"), { receipts: [row(claude("2026-12-26"), "paid")], items }).length, 0);
  assert.equal(findSimilar(claude("2026-12-26"), { receipts: [row(claude("2026-11-26"), "nov")], items }).length, 0);
});
