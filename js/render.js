// HTML for the feed and the statistics. Everything that comes from receipts or Claude is escaped.
import { icon } from "./icons.js";
import { needsChoice, needsPeriod } from "./pipeline.js";
import { NO_RECEIPT } from "./receipt.js";

export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const amount = (n) => n.toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const ron = (n) => `${amount(n)} lei`;
export const eur = (n) => `€${amount(n)}`.replace("€-", "-€");
const money = (row, currency) => (currency === "eur" ? eur(row.eur) : ron(row.ron));

const ERRORS = {
  network: "No connection. It will be sent by itself.",
  rate_limit: "Claude is busy. It will be sent again by itself.",
  overloaded: "Claude is overloaded. It will be sent again by itself.",
  rate_unavailable: "The exchange rate did not load. It will be sent again by itself.",
  auth: "Claude did not accept the API key. Check it in Settings.",
  no_credit: "No money left on the Claude API balance.",
  limit: "The monthly limit from Settings is reached. Raise it there to go on.",
  model_unavailable: "This Claude model is not available. Choose another in Settings.",
  too_large: "The files are too large. Send fewer at once.",
  refusal: "Claude declined to read this.",
  cut_off: "The receipt is too long for one reading. Send it in parts.",
  bad_json: "Claude's answer could not be read. Try again.",
  bad_subscription: "The spreadsheet did not accept this subscription.",
  too_many_steps: "The question needs too many steps. Make it narrower.",
  no_sheet: "The spreadsheet is not connected. Open Settings.",
  bad_code: "The spreadsheet did not accept the access code. Check it in Settings.",
  sheet_page: "The spreadsheet script did not answer. Check that it is deployed for “Anyone”.",
  bad_receipt: "The spreadsheet did not accept this receipt.",
  bad_action: "The script in the spreadsheet is old. Update it.",
  bad_category: "This category is not in the spreadsheet.",
  not_found: "This purchase is no longer in the spreadsheet.",
  bad_image: "This picture cannot be opened. Try a JPEG photo or a screenshot.",
  bad_video: "This video cannot be opened. Take a photo instead.",
  long_video: "The video is longer than a minute.",
  pdf_too_big: "The PDF is larger than 10 MB.",
  file_type: "Only photos, videos and PDF files.",
};
export const errorText = (code) => ERRORS[code] ?? `Something went wrong (${code}).`;

// Colour and icon of each category. The name always stands next to them, so colour is never the only sign.
const LOOKS = {
  "Еда": ["#3F9B3A", "food"], "Напитки": ["#0284C7", "drinks"], "Алкоголь": ["#A21CAF", "alcohol"],
  "Товары для дома": ["#B7791F", "home"], "Бытовая химия": ["#0EA5A0", "cleaning"], "Гигиена и косметика": ["#7C6CF2", "hygiene"],
  "Аптека": ["#B91C3C", "pharmacy"], "Одежда": ["#1D4ED8", "clothes"], "Залог за тару (SGR)": ["#9A4A1F", "deposit"],
  "Табак": ["#EA580C", "tobacco"], "Транспорт": ["#4338CA", "transport"], "Подписки": ["#0E7490", "repeat"], "Донаты": ["#DB2777", "heart"],
};
const lookOf = (category) => LOOKS[category] ?? ["#5B6B86", "other"];
const tile = (name, color) => `<span class="tile" style="--c:${color}">${icon(name)}</span>`;

// Length shows the size, the text shows the value.
export function bars(rows, currency, { tiles = false, color = "" } = {}) {
  const top = Math.max(...rows.map((r) => (currency === "eur" ? r.eur : r.ron)), 0.01);
  return `<div class="bars">${rows.map((r) => {
    const value = Math.max(0, currency === "eur" ? r.eur : r.ron);
    const [own, name] = lookOf(r.key);
    return `<div class="bar${tiles ? " with-tile" : ""}">${tiles ? tile(name, own) : ""}` +
      `<span class="bar-name">${esc(r.key)}</span><span class="bar-value">${money(r, currency)}</span>` +
      `<span class="bar-track"><span class="bar-fill" style="width:${((value / top) * 100).toFixed(1)}%${tiles || color ? `;background:${color || own}` : ""}"></span></span></div>`;
  }).join("")}</div>`;
}

const short = (n) => (n >= 10000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));

function columns(months, currency, active) {
  const value = (m) => Math.max(0, currency === "eur" ? m.eur : m.ron);
  const top = Math.max(...months.map(value), 0.01);
  return `<div class="cols">${months.map((m) =>
    `<button class="col${m.key === active ? " active" : ""}" data-action="month-open" data-key="${esc(m.key)}" aria-label="${monthName(m.key)}: ${money(m, currency)}">` +
    `<span class="col-value">${value(m) ? short(value(m)) : ""}</span><span class="col-track"><span class="col-fill" style="height:${((value(m) / top) * 100).toFixed(1)}%"></span></span>` +
    `<span class="col-name">${monthName(m.key).slice(0, 3)}</span></button>`).join("")}</div>`;
}

function files(entry) {
  if (!entry.thumbs?.length) return "";
  return `<div class="thumbs">${entry.thumbs.map((t) => (t ? `<img src="${esc(t)}" alt="">` : `<span class="file">${icon("file")}</span>`)).join("")}</div>`;
}

const cash = (n, currency) => (currency === "RON" ? ron(n) : currency === "EUR" ? eur(n) : `${amount(n)} ${esc(currency)}`);
const PERIOD_NAMES = { monthly: "Monthly", quarterly: "Every 3 months", yearly: "Yearly" };
const title = (data) => data.store || data.items[0].ru;
const choice = (action, key, label, extra) => `<button class="btn" data-action="${action}" data-key="${esc(key)}" ${extra}>${label}</button>`;

// A receipt that may be a purchase already added without one. It is not saved until the person answers.
function similarCard({ data, similar }, index) {
  const [s] = similar;
  const extra = `data-index="${index}"`;
  return `<div class="card glass">
    <div class="card-top">${tile("receipt", "#2F6FEB")}<div class="grow"><div class="name">${esc(title(data))}</div><div class="muted">${esc(data.date)} ${esc(data.time)}</div></div>
      <div class="sum"><div class="total">${cash(data.total, data.currency)}</div></div></div>
    <div class="check">Not saved yet. You already added a similar purchase without a receipt: <b>${esc(s.name)}</b>, ${esc(s.date)}, ${ron(s.ron)} (${eur(s.eur)}).</div>
    <div class="choices">${choice("similar", "replace", "Replace", extra)}${choice("similar", "both", "Keep both", extra)}</div>
  </div>`;
}

function receiptCard(item, index, categories) {
  const { data, result } = item;
  if (needsChoice(item)) return similarCard(item, index);
  if (!result) return "";
  const announced = result.status === "listed";
  const known = result.ron !== undefined;
  const factor = data.total && known ? { ron: result.ron / data.total, eur: result.eur / data.total } : { ron: 0, eur: 0 };
  const groups = new Map();
  for (const i of data.items) groups.set(i.category, (groups.get(i.category) ?? 0) + i.amount);
  const rows = [...groups].map(([key, sum]) => ({ key, ron: sum * factor.ron, eur: sum * factor.eur })).sort((a, b) => b.ron - a.ron);
  const duplicate = result.status === "duplicate";
  const state = item.replaced ? "Replaced by the receipt" : item.removed ? (announced ? "Not added" : "Deleted from the spreadsheet") : duplicate ? "Already in the spreadsheet, not saved again"
    : announced ? (item.listed ? "In the list, not charged yet" : "Not in the list yet") : "Saved";
  const check = data.noReceipt ? data.check.slice(NO_RECEIPT.length).replace(/^; /, "") : data.check;
  const ask = data.categoryUnclear && !duplicate && !item.removed;
  return `<div class="card glass${item.removed ? " removed" : ""}">
    <div class="card-top">${tile("receipt", "#2F6FEB")}<div class="grow"><div class="name">${esc(title(data))}</div><div class="muted">${esc(data.date)} ${esc(data.time)}</div></div>
      <div class="sum"><div class="total">${known ? ron(result.ron) : cash(data.total, data.currency)}</div><div class="muted">${known ? eur(result.eur) : ""}</div></div></div>
    ${known ? bars(rows, "ron", { tiles: true }) : ""}
    <details><summary>${data.items.length} items</summary><table>${data.items.map((i) =>
      `<tr><td>${esc(i.ru)}<div class="muted">${esc(i.ro)}</div></td><td class="num">${amount(i.amount)} ${esc(data.currency)}</td></tr>`).join("")}</table></details>
    ${check ? `<div class="check">Check: ${esc(check)}</div>` : ""}
    ${ask ? `<div class="ask">Which category is it?</div><div class="choices">${categories.map((c) => choice("category", c, esc(c), `data-receipt="${esc(result.id)}"`)).join("")}</div>` : ""}
    ${needsPeriod(item) && data.sub.period === "unclear" && !ask ? `<div class="ask">How often is it charged?</div><div class="choices">${[["monthly", "Monthly"], ["quarterly", "Every 3 months"], ["yearly", "Yearly"], ["once", "One-time"]].map(([key, label]) => choice("period", key, label, `data-index="${index}"`)).join("")}</div>` : ""}
    <div class="card-bottom"><span class="chips"><span class="chip ${duplicate || item.removed ? "chip-quiet" : "chip-ok"}">${state}</span>${data.noReceipt ? `<span class="chip chip-quiet">No receipt</span>` : ""}${item.listed && !item.removed ? `<span class="chip chip-quiet">${PERIOD_NAMES[data.sub.period]}</span>` : ""}</span>${duplicate || announced || item.removed ? "" : `<button class="btn" data-action="remove" data-receipt="${esc(result.id)}">${icon("trash")}Delete</button>`}</div>
  </div>`;
}

const claudeSays = (text) => `<div class="claude glass">${tile("sparkles", "#7C6CF2")}<div class="grow">${esc(text)}</div></div>`;

const PROGRESS = { queued: "In the queue…", reading: "Reading the receipt…", saving: "Saving to the spreadsheet…", thinking: "Counting…" };

export function renderEntry(entry, categories = []) {
  const parts = [];
  if (entry.kind === "question") parts.push(`<div class="question">${esc(entry.question)}</div>`);
  else parts.push(files(entry), entry.note ? `<div class="question">${esc(entry.note)}</div>` : "");
  if (PROGRESS[entry.status]) parts.push(`<div class="progress">${PROGRESS[entry.status]}</div>`);
  if (entry.status === "waiting") parts.push(`<div class="check">${esc(errorText(entry.error))}</div>`);
  if (entry.status === "failed") {
    parts.push(`<div class="err"><span>${esc(errorText(entry.error))}</span><button class="btn" data-action="retry">Try again</button></div>`);
  }
  if (entry.status === "unreadable") parts.push(`<div class="err"><span>Nothing was saved. ${esc(entry.problem || "No receipt or payment found.")}</span></div>`);
  parts.push(...(entry.receipts ?? []).map((item, i) => receiptCard(item, i, categories)));
  if (entry.answer) parts.push(claudeSays(entry.answer));
  if (entry.comment) parts.push(claudeSays(entry.comment));
  return `<article class="entry" data-id="${esc(entry.id)}">${parts.join("")}</article>`;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthName = (key) => `${MONTHS[Number(key.slice(5)) - 1]} ${key.slice(0, 4)}`;

const section = (title, name, body, meta = "") =>
  `<section class="panel glass"><div class="ph"><h2>${icon(name)}${title}</h2><span class="muted">${meta}</span></div>${body}</section>`;

const kpi = (name, color, label, value, hint = "") =>
  `<div class="kpi glass">${tile(name, color)}<div class="lbl">${label}</div><div class="val">${value}</div><div class="hint">${hint}</div></div>`;

// The line above the chat: what the month has cost so far. It opens the statistics.
export function renderMonth(report) {
  return `${tile("wallet", "#2F6FEB")}<span class="grow"><span class="lbl">${monthName(report.month)}</span>` +
    `<span class="val">${ron(report.total.ron)} <small>${eur(report.total.eur)}</small></span></span>` +
    `<span class="muted">${report.receipts} ${report.receipts === 1 ? "receipt" : "receipts"}</span>${icon("right")}`;
}

const dayName = (date) => `${Number(date.slice(8))} ${MONTHS[Number(date.slice(5, 7)) - 1].slice(0, 3)}${date.slice(0, 4) === String(new Date().getFullYear()) ? "" : ` ${date.slice(0, 4)}`}`;
const inDays = (n) => (n === 0 ? "today" : n === 1 ? "tomorrow" : n > 0 ? `in ${n} days` : n === -1 ? "yesterday" : `${-n} days ago`);

// The line under the month: what subscriptions cost and what comes next. It opens their page.
export function renderSubsLine(report) {
  const [next] = report.soon;
  const right = report.overdue.length ? `<span class="chip chip-up">${report.overdue.length} to confirm</span>`
    : `<span class="muted">${next ? `${esc(next.service)} ${inDays(next.days)}` : report.count ? "" : "none yet"}</span>`;
  return `${icon("repeat")}<span class="grow">Subscriptions${report.count ? ` <b>${ron(report.month.ron)}</b> <span class="muted">/ month</span>` : ""}</span>${right}${icon("right")}`;
}

export function renderSubs(report, currency) {
  const seg = (key, label) => `<button data-action="currency" data-key="${key}" aria-pressed="${currency === key}">${label}</button>`;
  const other = (row) => (currency === "eur" ? ron(row.ron) : eur(row.eur));
  const act = (action, key, label, primary = "") => `<button class="btn ${primary}" data-action="${action}" data-key="${esc(key)}">${label}</button>`;
  const price = (s) => {
    const up = s.previous > 0 && s.previous !== s.amount ? Math.round(((s.amount - s.previous) / s.previous) * 100) : 0;
    return `${money(s, currency)}<div class="muted">${s.currency === "RON" ? "" : `${cash(s.amount, s.currency)} `}${s.period === "monthly" ? "" : PERIOD_NAMES[s.period].toLowerCase()}</div>` +
      (up ? `<div><span class="chip ${up > 0 ? "chip-up" : "chip-ok"}">${up > 0 ? "+" : "−"}${Math.abs(up)}%</span> <span class="muted">was ${cash(s.previous, s.currency)}</span></div>` : "");
  };
  const line = (s, hint, buttons = "") => `<div class="sub"><div class="sub-top"><div class="grow"><b>${esc(s.service)}</b><div class="muted">${hint}</div></div><div class="num">${price(s)}</div></div>${buttons ? `<div class="choices">${buttons}</div>` : ""}</div>`;
  const when = (s) => (s.days === null ? "date not known" : `${dayName(s.next)}, ${inDays(s.days)}`);
  const spent = (title, look, sums, extra = "") => (sums.year.count || extra ? section(title, look, `<table><tr><td>This month</td><td class="num">${money(sums.month, currency)}</td></tr><tr><td>This year</td><td class="num">${money(sums.year, currency)}</td></tr>${extra}</table>`) : "");
  const head = `<div class="month-row"><b class="left">${report.count} active</b><span class="seg">${seg("ron", "Lei")}${seg("eur", "Euro")}</span></div>`;
  const empty = !report.count && !report.cancelled.length && !report.charged.year.count;
  if (empty) return `${head}<div class="empty"><p><b>No subscriptions yet.</b></p><p>Add them in the chat as they are charged: a screenshot or a text such as «Adobe 60 евро в месяц».<br>A coming charge works too: «Netflix спишет 12 евро 5 февраля».</p></div>`;
  const regular = report.donations.ron ? `<tr><td>Regular, a month</td><td class="num">${money(report.donations, currency)}</td></tr>` : "";
  return `${head}
    <div class="kpis">
      ${kpi("repeat", "#0E7490", "A month", money(report.month, currency), other(report.month))}
      ${kpi("months", "#7C6CF2", "A year", money(report.year, currency), other(report.year))}
      ${kpi("wallet", "#2F6FEB", "Charged this month", money(report.charged.month, currency), "donations included")}
      ${kpi("heart", "#DB2777", "Donations a month", money(report.donations, currency), "regular, not in the sums above")}
    </div>
    ${report.overdue.length ? section("Was it charged?", "alert", report.overdue.map((s) => line(s, when(s), act("sub-paid", s.id, "Paid", "primary") + act("sub-cancel", s.id, "Cancelled"))).join("")) : ""}
    ${report.soon.length ? section("Next 30 days", "months", report.soon.map((s) => line(s, when(s))).join("")) : ""}
    ${report.groups.map((g) => section(esc(g.name), g.name === "Донаты" ? "heart" : "repeat", g.list.map((s) =>
      `<details class="sub-more"><summary>${line(s, `${s.days === null ? "date not known" : `next ${dayName(s.next)}`}`)}</summary><div class="choices">${act("sub-cancel", s.id, "Cancelled")}${act("sub-remove", s.id, `${icon("trash")}Remove from the list`)}</div></details>`).join(""), `${money(g.sum, currency)} a month`)).join("")}
    ${spent("API top-ups", "wallet", report.topUps)}
    ${spent("Donations", "heart", report.given, regular)}
    ${report.cancelled.length ? section("Cancelled", "close", report.cancelled.map((s) => line(s, s.last ? `last charge ${dayName(s.last)}` : "never charged", act("sub-restore", s.id, "Active again") + act("sub-remove", s.id, `${icon("trash")}Remove`))).join("")) : ""}`;
}

export function renderStats(report, currency, { canGoNext }) {
  const { total, previous } = report;
  const now = currency === "eur" ? total.eur : total.ron;
  const before = currency === "eur" ? previous.eur : previous.ron;
  const other = currency === "eur" ? ron : eur;
  const otherOf = (row) => other(currency === "eur" ? row.ron : row.eur);
  const seg = (key, label) => `<button data-action="currency" data-key="${key}" aria-pressed="${currency === key}">${label}</button>`;
  const head = `<div class="month-row"><button class="ibtn" data-action="month-prev" aria-label="Previous month">${icon("left")}</button>
    <b>${monthName(report.month)}</b><button class="ibtn" data-action="month-next" aria-label="Next month"${canGoNext ? "" : " disabled"}>${icon("right")}</button>
    <span class="seg">${seg("ron", "Lei")}${seg("eur", "Euro")}</span></div>`;
  const months = section("Months", "months", columns(report.months, currency, report.month), currency === "eur" ? "euro" : "lei");
  if (!report.receipts) return `${head}<p class="empty">No receipts in this month.</p>${months}`;
  const percent = before ? Math.round(((now - before) / before) * 100) : 0;
  const grew = percent >= 0;
  return `${head}
    <div class="kpis">
      ${kpi("wallet", "#2F6FEB", "Spent", money(total, currency), otherOf(total))}
      ${kpi("receipt", "#0EA5A0", "Receipts", report.receipts, `${total.count} items`)}
      ${kpi("average", "#7C6CF2", "Average receipt", money(report.average, currency), otherOf(report.average))}
      ${before ? kpi(grew ? "up" : "down", grew ? "#C2410C" : "#15803D", "To last month", `${grew ? "+" : "−"}${Math.abs(percent)}%`, `was ${money(previous, currency)}`)
        : kpi("up", "#5B6B86", "To last month", "—", "no receipts then")}
    </div>
    <button class="btn primary wide" data-action="analyse">${icon("sparkles")}Ask Claude for an analysis</button>
    ${section("Categories", "chart", bars(report.categories, currency, { tiles: true }))}
    ${report.subcategories.length ? section("Food", "food", bars(report.subcategories, currency, { color: "#3F9B3A" })) : ""}
    ${months}
    ${section("Stores", "store", bars(report.stores, currency))}
    ${section("Top products", "basket", bars(report.products, currency))}
    ${report.prices.length ? section("Price changes", "prices", `<table>${report.prices.map((p) =>
      `<tr><td>${esc(p.product)}<div class="muted">${esc(p.printed)}</div></td><td class="num">${amount(p.before)} → ${amount(p.now)} lei/${esc(p.unit)}<div><span class="chip ${p.percent > 0 ? "chip-up" : "chip-ok"}">${p.percent > 0 ? "+" : "−"}${Math.abs(p.percent)}%</span> <span class="muted">since ${esc(p.since)}</span></div></td></tr>`).join("")}</table>`) : ""}`;
}
