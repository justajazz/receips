// The list of subscriptions: how a charge changes it, what is due, what it costs a month. No browser and no network.
import { round2, isRealDate, isRegular, sameName, DONATIONS, TOP_UPS } from "./receipt.js";
import { monthOf, total } from "./stats.js";

export const MONTHS_IN = { monthly: 1, quarterly: 3, yearly: 12 };
export const DEFAULT_GROUP = "Сервисы и программы";
const DAY = 86_400_000;
const SOON_DAYS = 30;

export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

export const shiftDate = (date, days) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);

// The same day of a later month, or the last day of that month: 31 January and a month is 28 February.
export function addPeriod(date, period) {
  const [y, m, d] = date.split("-").map(Number);
  const index = y * 12 + (m - 1) + MONTHS_IN[period];
  const year = Math.floor(index / 12);
  const month = index % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

const sameSum = (a, b) => a.currency === b.currency && Math.abs(a.total - b.total) < 0.005;
const CHARGE_DAYS = 5;
const CLOSE_PRICE = 1.5;

// A page with past payments often says how often only for some of them: the same sum of the same service has the same period.
export function settlePeriods(items) {
  for (const { data } of items.filter((i) => i.data.sub?.period === "unclear" && !i.removed)) {
    const twin = items.find((o) => MONTHS_IN[o.data.sub?.period] && sameName(o.data.sub.service, data.sub.service) && sameSum(o.data, data));
    if (twin) data.sub.period = twin.data.sub.period;
  }
}

// The saved payment that the list still waits for, if there is one.
export function findCharge(sub, receipts) {
  return receipts.filter((r) => r.date > (sub.last || "") && Math.abs(daysBetween(sub.next, r.date)) <= CHARGE_DAYS &&
    sameName(r.store, sub.service) && sameSum(r, { total: sub.amount, currency: sub.currency })).sort((a, b) => (a.date < b.date ? 1 : -1))[0] ?? null;
}

// The same payment saved once more: deleting one of the two changes nothing in the list.
export const hasTwin = (data, id, receipts) => receipts.some((r) => r.id !== id && r.date === data.date && sameName(r.store, data.store) && sameSum(r, data));

export const findSub = (subs, service) => subs.find((s) => sameName(s.service, service)) ?? null;

export function perMonth(sub) {
  const months = MONTHS_IN[sub.period] ?? 1;
  return { ron: sub.ron / months, eur: sub.eur / months };
}

// What a charge, or a notice of a coming one, does to the list.
// { unclear } - the period is unknown and has to be asked; { sub: null } - nothing to change.
export function updateSub(data, subs) {
  const { service, next, announced } = data.sub;
  const before = findSub(subs, service);
  // Without a stated period a very different sum may be an extra purchase and not the subscription: that is asked.
  const close = before && before.currency === data.currency && Math.max(before.amount, data.total) <= CLOSE_PRICE * Math.min(before.amount, data.total);
  const period = MONTHS_IN[data.sub.period] ? data.sub.period : close ? before.period : null;
  if (!period) return { unclear: true };
  // A receipt older than what the list already knows must not move the dates back.
  const known = before?.last || "";
  if (announced ? next && next <= known : data.date < known) return { period, before, sub: null };
  const sameMoney = before && before.currency === data.currency;
  const changed = sameMoney && Math.abs(before.amount - data.total) >= 0.005;
  const [item] = data.items;
  return {
    period,
    before,
    sub: {
      id: before?.id ?? `sub-${data.id}`,
      service: before?.service ?? service,
      group: before?.group || (item.category === DONATIONS ? DONATIONS : item.subcategory || DEFAULT_GROUP),
      amount: data.total,
      currency: data.currency,
      period,
      next: next && next > data.date ? next : announced ? next : addPeriod(data.date, period),
      status: "active",
      last: announced ? known : data.date,
      previous: changed ? before.amount : sameMoney ? before.previous || 0 : 0,
    },
  };
}

// Two services can cost the same on the same day. Without a time on the screenshot the spreadsheet would take the
// second one for a copy of the first, so receipts of other services are named here as different.
export function otherServices(data, receipts) {
  if (!isRegular(data.items[0]?.category)) return [];
  return receipts.filter((r) => r.date === data.date && r.currency === data.currency && Math.abs(r.total - data.total) < 0.005 &&
    r.store && data.store && !sameName(r.store, data.store)).map((r) => r.id);
}

// "Paid" on the page: the expense of a charge that had no receipt, in the shape the chat tool gives.
export function paidExpense(sub) {
  const donation = sub.group === DONATIONS;
  return { expenses: [{
    what: sub.service, amount: sub.amount, currency: sub.currency, date: sub.next, time: "", store: sub.service,
    category: donation ? DONATIONS : "Подписки", subcategory: donation ? "" : sub.group, category_unclear: false,
    service: sub.service, period: sub.period, next_charge: "", announced: false,
  }] };
}

const add = (list) => ({ ron: round2(list.reduce((s, x) => s + x.ron, 0)), eur: round2(list.reduce((s, x) => s + x.eur, 0)) });

// Everything the subscriptions page shows.
export function subsReport(data, today) {
  const all = data.subscriptions ?? [];
  const active = all.filter((s) => s.status === "active").map((s) => ({ ...s, days: isRealDate(s.next) ? daysBetween(today, s.next) : null }));
  const byDate = (a, b) => a.days - b.days || (a.service < b.service ? -1 : 1);
  const dated = active.filter((s) => s.days !== null);
  const paid = active.filter((s) => s.group !== DONATIONS);
  const month = add(paid.map(perMonth));
  const donations = add(active.filter((s) => s.group === DONATIONS).map(perMonth));
  const groups = new Map();
  for (const s of active) groups.set(s.group, [...(groups.get(s.group) ?? []), s]);
  const spent = (rows) => ({
    month: total(rows.filter((r) => monthOf(r.date) === monthOf(today))),
    year: total(rows.filter((r) => r.date.slice(0, 4) === today.slice(0, 4))),
  });
  return {
    count: active.length,
    month,
    year: add(paid.map((s) => ({ ron: perMonth(s).ron * 12, eur: perMonth(s).eur * 12 }))),
    donations,
    overdue: dated.filter((s) => s.days < 0).sort(byDate),
    soon: dated.filter((s) => s.days >= 0 && s.days <= SOON_DAYS).sort(byDate),
    groups: [...groups].map(([name, list]) => ({ name, sum: add(list.map(perMonth)), list: list.sort((a, b) => perMonth(b).ron - perMonth(a).ron) }))
      .sort((a, b) => (a.name === DONATIONS) - (b.name === DONATIONS) || b.sum.ron - a.sum.ron),
    cancelled: all.filter((s) => s.status === "cancelled"),
    charged: spent(data.items.filter((r) => isRegular(r.category))),
    topUps: spent(data.items.filter((r) => r.category !== DONATIONS && r.subcategory === TOP_UPS)),
    given: spent(data.items.filter((r) => r.category === DONATIONS)),
  };
}

// The list as Claude sees it when it answers a question.
export function subsContext(data, today) {
  const report = subsReport(data, today);
  return {
    per_month: report.month, per_year: report.year, regular_donations_per_month: report.donations,
    active: report.groups.flatMap((g) => g.list).map(({ service, group, amount, currency, period, next, last, ron, eur }) => ({ service, group, amount, currency, period, next, last, ron, eur })),
    cancelled: report.cancelled.map((s) => s.service),
  };
}
