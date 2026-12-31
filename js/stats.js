// Totals and comparisons over the saved purchases. Works on plain arrays, no browser and no network.
import { round2, isNoReceipt, isRegular } from "./receipt.js";

const LIST_LIMIT = 60;

export const monthOf = (date) => date.slice(0, 7);

export function shiftMonth(month, by) {
  const [y, m] = month.split("-").map(Number);
  const index = y * 12 + (m - 1) + by;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function total(rows) {
  return {
    ron: round2(rows.reduce((s, r) => s + r.ron, 0)),
    eur: round2(rows.reduce((s, r) => s + r.eur, 0)),
    count: rows.length,
  };
}

export function groupBy(rows, keyOf) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups].map(([key, list]) => ({ key, ...total(list) })).sort((a, b) => b.ron - a.ron || (a.key < b.key ? -1 : 1));
}

const KEYS = {
  month: (r) => monthOf(r.date),
  category: (r) => r.category,
  subcategory: (r) => r.subcategory,
  store: (r) => r.store,
  product: (r) => r.ru,
};

const has = (value, part) => value.toLowerCase().includes(part.toLowerCase());

export function filterItems(items, { from = "", to = "", category = "", subcategory = "", store = "", text = "" } = {}) {
  return items.filter((r) =>
    (!from || r.date >= from) && (!to || r.date <= to) &&
    (!category || r.category.toLowerCase() === category.toLowerCase()) &&
    (!subcategory || r.subcategory.toLowerCase() === subcategory.toLowerCase()) &&
    (!store || has(r.store, store)) && (!text || has(r.ro, text) || has(r.ru, text)));
}

// The tool Claude uses to answer questions.
export function queryPurchases(items, args) {
  const rows = filterItems(items, args);
  const result = { total: total(rows) };
  if (args.group_by && args.group_by !== "none") {
    const groups = groupBy(rows, KEYS[args.group_by]);
    if (args.group_by === "month") groups.sort((a, b) => (a.key < b.key ? -1 : 1));
    return { ...result, groups: groups.slice(0, LIST_LIMIT), more_groups: Math.max(0, groups.length - LIST_LIMIT) };
  }
  const listed = [...rows].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, LIST_LIMIT)
    .map(({ date, store, ro, ru, category, qty, unit, ron, eur }) => ({ date, store, ro, ru, category, qty, unit, ron, eur }));
  return { ...result, items: listed, more_items: rows.length - listed.length };
}

const unitPrice = (r) => (r.qty > 0 && r.ron > 0 ? round2(r.ron / r.qty) : 0);

// Products bought before under the same printed name, whose price per unit has changed since the previous purchase.
export function priceChanges(items, { month = "", receiptIds = null } = {}) {
  const byProduct = new Map();
  for (const r of [...items].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    const price = unitPrice(r);
    if (!price) continue;
    const key = `${r.ro.toLowerCase()}|${r.unit}`;
    if (!byProduct.has(key)) byProduct.set(key, []);
    byProduct.get(key).push({ ...r, price });
  }
  const changes = [];
  for (const list of byProduct.values()) {
    const last = list.at(-1);
    if (month && monthOf(last.date) !== month) continue;
    if (receiptIds && !receiptIds.includes(last.receiptId)) continue;
    const before = list.filter((r) => r.date < last.date).at(-1);
    if (!before) continue;
    const percent = Math.round(((last.price - before.price) / before.price) * 100);
    if (Math.abs(percent) < 2) continue;
    changes.push({ product: last.ru, printed: last.ro, unit: last.unit, before: before.price, now: last.price, percent, since: before.date });
  }
  return changes.sort((a, b) => Math.abs(b.percent) - Math.abs(a.percent));
}

// Without a receipt there is only a sum, not a price: a longer taxi ride is not a more expensive one.
// Subscriptions in other currencies move with the exchange rate; their page shows real changes.
function pricedItems(data) {
  const skip = new Set(data.receipts.filter((r) => isNoReceipt(r.check)).map((r) => r.id));
  return data.items.filter((i) => !skip.has(i.receiptId) && !isRegular(i.category));
}

// What Claude sees when it comments on a new receipt.
export function commentData(data, receiptIds, today) {
  const month = monthOf(today);
  const previous = shiftMonth(month, -1);
  const items = data.items;
  const thisMonth = items.filter((r) => monthOf(r.date) === month && r.date <= today);
  const sameDays = items.filter((r) => monthOf(r.date) === previous && r.date.slice(8) <= today.slice(8));
  return {
    today,
    new_receipts: data.receipts.filter((r) => receiptIds.includes(r.id)).map(({ store, date, ron, eur }) => ({
      store, date, ron, eur,
    })),
    new_receipts_by_category: groupBy(items.filter((r) => receiptIds.includes(r.receiptId)), KEYS.category),
    this_month: { ...total(thisMonth), by_category: groupBy(thisMonth, KEYS.category) },
    same_days_last_month: { ...total(sameDays), by_category: groupBy(sameDays, KEYS.category) },
    last_month_total: total(items.filter((r) => monthOf(r.date) === previous)),
    price_changes: priceChanges(pricedItems(data), { receiptIds }).slice(0, 5),
  };
}

// Everything the statistics screen shows for one month.
export function monthReport(data, month) {
  const items = data.items.filter((r) => monthOf(r.date) === month);
  const receipts = data.receipts.filter((r) => monthOf(r.date) === month);
  const previous = total(data.items.filter((r) => monthOf(r.date) === shiftMonth(month, -1)));
  const sum = total(items);
  const months = [];
  for (let i = 5; i >= 0; i -= 1) {
    const key = shiftMonth(month, -i);
    months.push({ key, ...total(data.items.filter((r) => monthOf(r.date) === key)) });
  }
  return {
    month,
    total: sum,
    previous,
    receipts: receipts.length,
    average: receipts.length ? { ron: round2(sum.ron / receipts.length), eur: round2(sum.eur / receipts.length) } : { ron: 0, eur: 0 },
    categories: groupBy(items, KEYS.category),
    subcategories: groupBy(items.filter((i) => !isRegular(i.category)), KEYS.subcategory),
    stores: groupBy(items, KEYS.store),
    products: groupBy(items, KEYS.product).slice(0, 10),
    prices: priceChanges(pricedItems(data), { month }).slice(0, 10),
    months,
  };
}
