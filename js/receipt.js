// Turns what Claude read into a receipt ready for the spreadsheet. All arithmetic is here, not in Claude.

export const TOLERANCE = 0.05;
const MAX_AGE_DAYS = 730;
const DAY = 86_400_000;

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

export function normalizeReceipt(raw, { id, today, categories }) {
  const notes = [];
  const names = categories.map((c) => c.name);
  const other = names.includes("Другое") ? "Другое" : names.at(-1);
  const rawItems = (raw.items ?? []).filter((item) => (item.name_original || item.name_ru) && num(item.amount) !== 0);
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

  const dateProblem = checkDate(raw.date, today);
  if (dateProblem) notes.push(dateProblem);

  return {
    receipt: {
      id,
      store: (raw.store || "Unknown store").trim(),
      address: (raw.address ?? "").trim(),
      receiptNo: (raw.receipt_no ?? "").trim(),
      date: dateProblem ? today : raw.date,
      time: /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.time ?? "") ? raw.time : "",
      currency: /^[A-Z]{3}$/.test(raw.currency ?? "") ? raw.currency : "RON",
      total,
      check: notes.join("; "),
      items,
    },
    mismatch,
  };
}

// Two readings of the same photos: keep the one whose sums fit better.
export function betterReading(first, second) {
  if (!second.length) return first;
  const score = (list) => list.reduce((s, r) => s + r.mismatch, 0);
  return score(second) < score(first) ? second : first;
}
