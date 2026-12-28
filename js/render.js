// HTML for the feed and the statistics. Everything that comes from receipts or Claude is escaped.
import { icon } from "./icons.js";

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
  too_many_steps: "The question needs too many steps. Make it narrower.",
  no_sheet: "The spreadsheet is not connected. Open Settings.",
  bad_code: "The spreadsheet did not accept the access code. Check it in Settings.",
  sheet_page: "The spreadsheet script did not answer. Check that it is deployed for “Anyone”.",
  bad_receipt: "The spreadsheet did not accept this receipt.",
  bad_image: "This picture cannot be opened. Try a JPEG photo or a screenshot.",
  bad_video: "This video cannot be opened. Take a photo instead.",
  long_video: "The video is longer than a minute.",
  pdf_too_big: "The PDF is larger than 10 MB.",
  file_type: "Only photos, videos and PDF files.",
};
export const errorText = (code) => ERRORS[code] ?? `Something went wrong (${code}).`;

// One series, one colour: length shows the size, the text shows the value.
export function bars(rows, currency, { action = "" } = {}) {
  const top = Math.max(...rows.map((r) => (currency === "eur" ? r.eur : r.ron)), 0.01);
  return `<div class="bars">${rows.map((r) => {
    const value = Math.max(0, currency === "eur" ? r.eur : r.ron);
    const tag = action ? "button" : "div";
    return `<${tag} class="bar${r.active ? " active" : ""}"${action ? ` data-action="${action}" data-key="${esc(r.key)}"` : ""}>` +
      `<span class="bar-name">${esc(r.label ?? r.key)}</span><span class="bar-value">${money(r, currency)}</span>` +
      `<span class="bar-track"><span class="bar-fill" style="width:${((value / top) * 100).toFixed(1)}%"></span></span></${tag}>`;
  }).join("")}</div>`;
}

function files(entry) {
  if (!entry.thumbs?.length) return "";
  return `<div class="thumbs">${entry.thumbs.map((t) => (t ? `<img src="${esc(t)}" alt="">` : `<span class="file">${icon("file")}</span>`)).join("")}</div>`;
}

function receiptCard(item) {
  const { data, result } = item;
  if (!result) return "";
  const factor = data.total ? { ron: result.ron / data.total, eur: result.eur / data.total } : { ron: 0, eur: 0 };
  const groups = new Map();
  for (const i of data.items) groups.set(i.category, (groups.get(i.category) ?? 0) + i.amount);
  const rows = [...groups].map(([key, sum]) => ({ key, ron: sum * factor.ron, eur: sum * factor.eur })).sort((a, b) => b.ron - a.ron);
  const duplicate = result.status === "duplicate";
  const state = item.removed ? "Deleted from the spreadsheet" : duplicate ? "Already in the spreadsheet, not saved again" : "Saved";
  return `<div class="card${item.removed ? " removed" : ""}">
    <div class="card-top"><b>${esc(data.store)}</b><span class="muted">${esc(data.date)} ${esc(data.time)}</span></div>
    <div class="total">${ron(result.ron)} <span class="total-eur">${eur(result.eur)}</span></div>
    ${bars(rows, "ron")}
    <details><summary>${data.items.length} items</summary><table>${data.items.map((i) =>
      `<tr><td>${esc(i.ru)}<div class="muted">${esc(i.ro)}</div></td><td class="num">${amount(i.amount)} ${esc(data.currency)}</td></tr>`).join("")}</table></details>
    ${data.check ? `<div class="check">Check: ${esc(data.check)}</div>` : ""}
    <div class="card-bottom"><span class="muted">${state}</span>${duplicate || item.removed ? "" : `<button class="link danger" data-action="remove" data-receipt="${esc(result.id)}">Delete</button>`}</div>
  </div>`;
}

const PROGRESS = { queued: "In the queue…", reading: "Reading the receipt…", saving: "Saving to the spreadsheet…", thinking: "Counting…" };

export function renderEntry(entry) {
  const parts = [];
  if (entry.kind === "question") parts.push(`<div class="question">${esc(entry.question)}</div>`);
  else parts.push(files(entry), entry.note ? `<div class="question">${esc(entry.note)}</div>` : "");
  if (PROGRESS[entry.status]) parts.push(`<div class="progress">${PROGRESS[entry.status]}</div>`);
  if (entry.status === "waiting") parts.push(`<div class="check">${esc(errorText(entry.error))}</div>`);
  if (entry.status === "failed") {
    parts.push(`<div class="err"><span>${esc(errorText(entry.error))}</span><button class="link" data-action="retry">Try again</button></div>`);
  }
  if (entry.status === "unreadable") parts.push(`<div class="err"><span>Nothing was saved. ${esc(entry.problem || "No receipt found.")}</span></div>`);
  parts.push(...(entry.receipts ?? []).map(receiptCard));
  if (entry.answer) parts.push(`<div class="claude">${esc(entry.answer)}</div>`);
  if (entry.comment) parts.push(`<div class="claude">${esc(entry.comment)}</div>`);
  return `<article class="entry" data-id="${esc(entry.id)}">${parts.join("")}</article>`;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthName = (key) => `${MONTHS[Number(key.slice(5)) - 1]} ${key.slice(0, 4)}`;

const section = (title, body) => `<section class="block"><h2>${title}</h2>${body}</section>`;

export function renderStats(report, currency, { canGoNext }) {
  const { total, previous } = report;
  const now = currency === "eur" ? total.eur : total.ron;
  const before = currency === "eur" ? previous.eur : previous.ron;
  const change = before ? `${now >= before ? "+" : "−"}${Math.abs(Math.round(((now - before) / before) * 100))}% to the month before (${money(previous, currency)})` : "";
  const head = `<div class="month-row"><button class="icon-btn" data-action="month-prev" aria-label="Previous month">${icon("left")}</button>
    <b>${monthName(report.month)}</b><button class="icon-btn" data-action="month-next" aria-label="Next month"${canGoNext ? "" : " disabled"}>${icon("right")}</button></div>
    <div class="switch"><button data-action="currency" data-key="ron" aria-pressed="${currency === "ron"}">Lei</button><button data-action="currency" data-key="eur" aria-pressed="${currency === "eur"}">Euro</button></div>`;
  if (!report.receipts) return `${head}<p class="empty">No receipts in this month.</p>`;
  return `${head}
    <div class="hero">${money(total, currency)}</div>
    <div class="muted center">${currency === "eur" ? ron(total.ron) : eur(total.eur)} · ${report.receipts} ${report.receipts === 1 ? "receipt" : "receipts"} · average ${money(report.average, currency)}</div>
    ${change ? `<div class="muted center">${change}</div>` : ""}
    <button class="primary" data-action="analyse">Ask Claude for an analysis</button>
    ${section("Categories", bars(report.categories, currency))}
    ${report.subcategories.length ? section("Food", bars(report.subcategories, currency)) : ""}
    ${section("Stores", bars(report.stores, currency))}
    ${section("Top products", bars(report.products, currency))}
    ${report.prices.length ? section("Price changes", `<table>${report.prices.map((p) =>
      `<tr><td>${esc(p.product)}<div class="muted">${esc(p.printed)}</div></td><td class="num">${amount(p.before)} → ${amount(p.now)} lei/${esc(p.unit)}<div class="muted">${p.percent > 0 ? "+" : "−"}${Math.abs(p.percent)}% since ${esc(p.since)}</div></td></tr>`).join("")}</table>`) : ""}
    ${section("Months", bars(report.months.map((m) => ({ ...m, label: monthName(m.key), active: m.key === report.month })), currency, { action: "month-open" }))}`;
}
