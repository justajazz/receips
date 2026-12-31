// Turns what Claude read into a receipt ready for the spreadsheet. All arithmetic is here, not in Claude.

export const TOLERANCE = 0.05;
const MAX_AGE_DAYS = 730;
const DAY = 86_400_000;
const OTHER = "Другое";

// Payments of these categories are also kept in the list of subscriptions.
export const SUBSCRIPTIONS = "Подписки";
export const DONATIONS = "Донаты";
export const TOP_UPS = "Пополнения API";
export const isRegular = (category) => category === SUBSCRIPTIONS || category === DONATIONS;
const plain = (name) => String(name ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
export const sameName = (a, b) => plain(a) !== "" && plain(a) === plain(b);

// The mark in the Check column of a purchase that was typed in or read from a payment screenshot.
export const NO_RECEIPT = "No receipt";
export const isNoReceipt = (check) => String(check ?? "").startsWith(NO_RECEIPT);

export const round2 = (n) => Math.round((n + (n < 0 ? -1e-9 : 1e-9)) * 100) / 100;
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const sum = (list) => round2(list.reduce((s, n) => s + n, 0));

export function isRealDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text ?? "")) return false;
  const d = new Date(`${text}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

function checkDate(date, today) {
  if (!isRealDate(date)) return "The date is not readable, today is used";
  const age = (Date.parse(today) - Date.parse(date)) / DAY;
  if (age < -1 || age > MAX_AGE_DAYS) return `The date ${date} looks wrong, today is used`;
  return null;
}

// A discount on the whole receipt is shared between the lines in proportion to their price.
export function shareDiscount(amounts, discount) {
  if (!(discount > 0)) return amounts;
  const base = amounts.reduce((s, a) => s + Math.max(a, 0), 0);
  if (base <= 0) return amounts;
  const result = amounts.map((a) => (a > 0 ? round2(a - (discount * a) / base) : a));
  const diff = round2(sum(amounts) - discount - sum(result));
  if (diff !== 0) {
    const largest = result.indexOf(Math.max(...result));
    result[largest] = round2(result[largest] + diff);
  }
  return result;
}

// "unclear" with a stated next date is often clear after all.
function periodOf(raw, date) {
  if (["monthly", "quarterly", "yearly"].includes(raw.period)) return raw.period;
  if (raw.announced !== true && isRealDate(raw.next_charge)) {
    const days = (Date.parse(raw.next_charge) - Date.parse(date)) / DAY;
    if (days >= 27 && days <= 32) return "monthly";
    if (days >= 88 && days <= 93) return "quarterly";
    if (days >= 363 && days <= 367) return "yearly";
  }
  return raw.period === "unclear" || raw.announced === true ? "unclear" : "once";
}

export function normalizeReceipt(raw, { id, today, categories }) {
  const noReceipt = raw.no_receipt === true;
  const notes = noReceipt ? [NO_RECEIPT] : [];
  const names = categories.map((c) => c.name);
  const other = names.includes(OTHER) ? OTHER : names.at(-1);
  const regular = (raw.items ?? []).some((item) => isRegular(item.category) && names.includes(item.category));
  // A coming charge that is not a subscription is not a purchase yet.
  const listed = raw.announced === true && !regular ? [] : raw.items ?? [];
  const rawItems = listed.filter((item) => (item.name_original || item.name_ru) && num(item.amount) !== 0);
  const discount = Math.abs(num(raw.receipt_discount));
  const amounts = shareDiscount(rawItems.map((item) => round2(num(item.amount))), discount);

  const items = rawItems.map((item, i) => {
    const category = names.includes(item.category) ? item.category : other;
    const subs = categories.find((c) => c.name === category)?.subcategories ?? [];
    const qty = num(item.quantity) || 1;
    return {
      ro: (item.name_original || item.name_ru).trim(),
      ru: (item.name_ru || item.name_original).trim(),
      category,
      subcategory: subs.includes(item.subcategory) ? item.subcategory : "",
      qty,
      unit: item.unit || "pcs",
      unitPrice: round2(num(item.unit_price) || amounts[i] / qty),
      discount: round2(Math.abs(num(item.discount)) + (num(item.amount) - amounts[i])),
      amount: amounts[i],
    };
  });

  const itemsSum = sum(amounts);
  const total = num(raw.total) ? round2(num(raw.total)) : itemsSum;
  const diff = round2(itemsSum - total);
  const mismatch = Math.abs(diff) > TOLERANCE ? Math.abs(diff) : 0;
  if (mismatch) notes.push(`Items add up to ${itemsSum.toFixed(2)}, the total is ${total.toFixed(2)}`);
  if (!num(raw.total)) notes.push("The total is not readable, the sum of the items is used");

  const announced = raw.announced === true;
  const dateProblem = announced ? null : checkDate(raw.date, today);
  if (dateProblem) notes.push(dateProblem);
  const date = dateProblem || announced ? today : raw.date;
  const store = (raw.store || (noReceipt ? "" : "Unknown store")).trim();
  const service = (raw.service || raw.store || items[0]?.ru || "").trim();
  const period = regular ? periodOf(raw, date) : "once";

  return {
    receipt: {
      id,
      store: regular ? store || service : store,
      address: (raw.address ?? "").trim(),
      receiptNo: (raw.receipt_no ?? "").trim(),
      date,
      time: /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.time ?? "") ? raw.time : "",
      currency: /^[A-Z]{3}$/.test(raw.currency ?? "") ? raw.currency : "RON",
      total,
      check: notes.join("; "),
      noReceipt,
      categoryUnclear: noReceipt && raw.category_unclear === true,
      sub: period === "once" ? null : { service, period, next: isRealDate(raw.next_charge) ? raw.next_charge : "", announced },
      items,
    },
    mismatch,
  };
}

// Purchases typed in the chat, in the shape of what Claude reads from a photo.
export function expensesToRaw(input) {
  const expenses = Array.isArray(input?.expenses) ? input.expenses : [];
  if (!expenses.length) throw new Error("No expenses given.");
  return expenses.map((e) => {
    if (!(num(e.amount) > 0)) throw new Error("The amount must be more than 0. Ask the person for it.");
    if (!e.what?.trim()) throw new Error("Say what was bought.");
    if (e.announced && !isRegular(e.category)) throw new Error("A coming payment is saved only for a subscription or a donation. Save nothing.");
    return {
      service: e.service, period: e.period, next_charge: e.next_charge, announced: e.announced,
      store: e.store, address: "", date: e.date, time: e.time, receipt_no: "", currency: e.currency, receipt_discount: 0, total: e.amount,
      no_receipt: true, category_unclear: e.category_unclear,
      items: [{
        name_original: e.what, name_ru: e.what, quantity: 1, unit: "pcs", unit_price: e.amount, discount: 0, amount: e.amount,
        category: e.category, subcategory: e.subcategory,
      }],
    };
  });
}

const CLOSE = 0.2;

// Saved purchases without a receipt that may be the same purchase as this receipt, the closest first.
// A typed amount is often approximate, so up to 20% apart is close when the shop or the category is the same.
// Subscriptions are different services at similar prices, so for them the category says nothing.
export function findSimilar(receipt, data) {
  const categoriesOf = (items) => new Set(items.map((i) => i.category).filter((c) => c !== OTHER && !isRegular(c)));
  const own = categoriesOf(receipt.items);
  const name = receipt.store.toLowerCase();
  const regular = receipt.items.some((i) => isRegular(i.category));
  return data.receipts.flatMap((r) => {
    if (r.id === receipt.id || !isNoReceipt(r.check)) return [];
    // The payment of a subscription confirmed with "Paid" has the expected date, the real one can be some days off.
    const service = regular && sameName(r.store, receipt.store);
    if (Math.abs(Date.parse(r.date) - Date.parse(receipt.date)) > (service ? 5 : 1) * DAY) return [];
    // The same payment on the next screenshot of a billing page: the spreadsheet answers "already there" without a question.
    if (service && r.date === receipt.date && r.currency === receipt.currency && Math.abs(r.total - receipt.total) < 0.005) return [];
    let gap;
    if (r.currency === receipt.currency) gap = Math.abs(r.total - receipt.total) / Math.max(r.total, receipt.total);
    else {
      const lei = receipt.currency === "RON" ? receipt.total : receipt.currency === "EUR" ? receipt.total * r.rate : 0;
      if (!lei) return [];
      gap = Math.abs(r.ron - lei) / Math.max(r.ron, lei);
    }
    const other = r.store.toLowerCase();
    const sameStore = Boolean(name && other) && (name.includes(other) || other.includes(name));
    const items = data.items.filter((i) => i.receiptId === r.id);
    const sameCategory = [...categoriesOf(items)].some((c) => own.has(c));
    if (!(gap < 0.0005 || (gap <= CLOSE && (sameStore || sameCategory)))) return [];
    return [{ id: r.id, name: r.store || items[0]?.ru || "", date: r.date, ron: r.ron, eur: r.eur, gap }];
  }).sort((a, b) => a.gap - b.gap);
}

// Two readings of the same photos: keep the one whose sums fit better.
export function betterReading(first, second) {
  if (!second.length) return first;
  const score = (list) => list.reduce((s, r) => s + r.mismatch, 0);
  return score(second) < score(first) ? second : first;
}
