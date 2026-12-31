/**
 * Receips: saves receipts sent by the phone app into this spreadsheet.
 * Lives inside the spreadsheet (Extensions -> Apps Script) and is deployed as a web app.
 * The access code is created by setup() and kept in Script Properties, never in this file.
 *
 * @OnlyCurrentDoc
 */

const SCRIPT_VERSION = 3;
const ITEM_COLUMNS = 15;
const RECEIPT_COLUMNS = 14;
const SUBSCRIPTION_HEAD = ["ID", "Service", "Group", "Amount", "Currency", "Period", "Next charge", "Status", "Last charge",
  "Previous amount", "RON", "EUR", "Reminded", "Updated"];
const APP_URL = "https://justajazz.github.io/receips/#subscriptions";

// ---------- run by hand in the spreadsheet ----------

function onOpen() {
  SpreadsheetApp.getUi().createMenu("Receips")
    .addItem("Show access code", "showCode")
    .addItem("Replace access code", "replaceCode")
    .addToUi();
}

// Run once in the editor: Google asks for permissions, and the access code is created.
function setup() {
  const code = getCode_() || newCode_();
  console.log("Access code: " + code);
}

function showCode() {
  const code = getCode_() || newCode_();
  const html = HtmlService.createHtmlOutput(
    '<p style="font:14px sans-serif">Paste this code into the app together with the web app URL.</p>' +
    '<input style="width:100%;font:14px monospace;padding:6px" readonly onclick="this.select()" value="' + code + '">',
  ).setWidth(420).setHeight(110);
  SpreadsheetApp.getUi().showModalDialog(html, "Receips access code");
}

function replaceCode() {
  newCode_();
  showCode();
}

function getCode_() {
  return PropertiesService.getScriptProperties().getProperty("ACCESS_CODE");
}

function newCode_() {
  const code = Utilities.getUuid().replace(/-/g, "");
  PropertiesService.getScriptProperties().setProperty("ACCESS_CODE", code);
  return code;
}

// ---------- web app ----------

function doGet() {
  return json_({ ok: true, app: "receips", version: SCRIPT_VERSION });
}

function doPost(e) {
  try {
    const request = JSON.parse(e.postData.contents);
    const code = getCode_();
    if (!code || request.code !== code) return json_({ ok: false, error: "bad_code" });
    switch (request.action) {
      case "data": return json_(readAll_());
      case "save": return json_(withLock_(() => saveReceipt_(request.receipt, request)));
      case "category": return json_(withLock_(() => setCategory_(request.id, request.category)));
      case "delete": return json_(withLock_(() => deleteReceipt_(request.id)));
      case "subscription": return json_(withLock_(() => saveSubscription_(request.subscription)));
      default: return json_({ ok: false, error: "bad_action" });
    }
  } catch (err) {
    const known = err && err.message === "rate_unavailable";
    return json_({ ok: false, error: known ? "rate_unavailable" : "script_error", message: String(err && err.message) });
  }
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function withLock_(work) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const result = work();
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

// ---------- sheets ----------

function sheet_(name) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet) throw new Error("Sheet not found: " + name);
  return sheet;
}

function timeZone_() {
  return SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
}

function rows_(sheet, columns) {
  const last = sheet.getLastRow();
  return last < 2 ? [] : sheet.getRange(2, 1, last - 1, columns).getValues();
}

function dateText_(value) {
  return value instanceof Date ? Utilities.formatDate(value, timeZone_(), "yyyy-MM-dd") : String(value);
}

// The leading apostrophe keeps text as text: a product name that starts with "=" must not become a formula,
// and a receipt number must not lose its zeros.
function text_(value) {
  const text = String(value === undefined || value === null ? "" : value).slice(0, 300);
  return text === "" ? "" : "'" + text;
}

function num_(value) {
  const n = Number(value);
  return isFinite(n) ? n : 0;
}

function round2_(n) {
  return Math.round((n + (n < 0 ? -1e-9 : 1e-9)) * 100) / 100;
}

function readReceipts_() {
  return rows_(sheet_("Receipts"), RECEIPT_COLUMNS).filter((r) => r[0] !== "").map((r) => ({
    id: String(r[0]), date: dateText_(r[1]), time: timeText_(r[2]), store: String(r[3]), items: num_(r[6]),
    total: num_(r[7]), currency: String(r[8]), rate: num_(r[9]), ron: num_(r[10]), eur: num_(r[11]), check: String(r[12]),
  }));
}

function timeText_(value) {
  return value instanceof Date ? Utilities.formatDate(value, timeZone_(), "HH:mm") : String(value);
}

function readAll_() {
  const categories = rows_(sheet_("Categories"), 3).filter((r) => r[0] !== "").map((r) => ({
    name: String(r[0]).trim(),
    subcategories: String(r[1]).split(",").map((s) => s.trim()).filter(String),
    hint: String(r[2]).trim(),
  }));
  const items = rows_(sheet_("Items"), ITEM_COLUMNS).filter((r) => r[14] !== "").map((r) => ({
    date: dateText_(r[0]), store: String(r[1]), ro: String(r[2]), ru: String(r[3]), category: String(r[4]),
    subcategory: String(r[5]), qty: num_(r[6]), unit: String(r[7]), amount: num_(r[10]), currency: String(r[11]),
    ron: num_(r[12]), eur: num_(r[13]), receiptId: String(r[14]),
  }));
  return { ok: true, version: SCRIPT_VERSION, categories: categories, receipts: readReceipts_(), items: items,
    subscriptions: readSubscriptions_() };
}

function findDuplicate_(receipt, saved) {
  return saved.find((r) =>
    r.date === receipt.date && r.currency === receipt.currency && Math.abs(r.total - receipt.total) < 0.005 &&
    (!r.time || !receipt.time || r.time === receipt.time)) || null;
}

// options.force: save even if the same purchase is there (typed purchases: two bus tickets a day are normal).
// options.ignore: ids that are not counted as the same purchase. options.replaces: an id to delete after saving.
function saveReceipt_(receipt, options) {
  if (!receipt || !receipt.id || !/^\d{4}-\d{2}-\d{2}$/.test(receipt.date) || !Array.isArray(receipt.items) || !receipt.items.length) {
    return { ok: false, error: "bad_receipt" };
  }
  const saved = readReceipts_();
  // The phone sends again when it did not hear the answer: the same id is the same receipt.
  const same = saved.find((r) => r.id === receipt.id);
  if (same) {
    if (options.replaces && options.replaces !== receipt.id) deleteReceipt_(options.replaces);
    return { ok: true, status: "saved", receipt: same };
  }
  const ignore = Array.isArray(options.ignore) ? options.ignore : [];
  const duplicate = options.force ? null : findDuplicate_(receipt, saved.filter((r) => ignore.indexOf(r.id) < 0));
  if (duplicate) return { ok: true, status: "duplicate", receipt: duplicate };

  const rates = ratesFor_(receipt.date, receipt.currency, saved);
  const toEur = 1 / rates.own;
  const toRon = receipt.currency === "RON" ? 1 : rates.ron / rates.own;
  const amounts = receipt.items.map((item) => num_(item.amount));
  const ron = convert_(amounts, toRon);
  const eur = convert_(amounts, toEur);
  const date = Utilities.parseDate(receipt.date, timeZone_(), "yyyy-MM-dd");
  const total = num_(receipt.total);

  const itemRows = receipt.items.map((item, i) => [
    date, text_(receipt.store), text_(item.ro), text_(item.ru), text_(item.category), text_(item.subcategory),
    num_(item.qty), text_(item.unit), num_(item.unitPrice), num_(item.discount), amounts[i], receipt.currency,
    ron[i], eur[i], receipt.id,
  ]);
  const row = {
    id: receipt.id, date: receipt.date, time: receipt.time || "", store: receipt.store, items: itemRows.length, total: total,
    currency: receipt.currency, rate: rates.ron, ron: round2_(total * toRon), eur: round2_(total * toEur), check: receipt.check || "",
  };
  append_(sheet_("Items"), itemRows);
  append_(sheet_("Receipts"), [[
    receipt.id, date, text_(row.time), text_(receipt.store), text_(receipt.address), text_(receipt.receiptNo), row.items, total,
    receipt.currency, rates.ron, row.ron, row.eur, text_(row.check), new Date(),
  ]]);
  if (options.replaces) deleteReceipt_(options.replaces);
  return { ok: true, status: "saved", receipt: row };
}

function append_(sheet, rows) {
  const start = sheet.getLastRow() + 1;
  const missing = start + rows.length - 1 - sheet.getMaxRows();
  if (missing > 0) sheet.insertRowsAfter(sheet.getMaxRows(), missing + 200);
  sheet.getRange(start, 1, rows.length, rows[0].length).setValues(rows);
}

// Rounds every line to cents and gives the rounding difference to the largest line, so lines add up to the sum.
function convert_(amounts, factor) {
  const result = amounts.map((a) => round2_(a * factor));
  const target = round2_(amounts.reduce((s, a) => s + a, 0) * factor);
  const diff = round2_(target - result.reduce((s, a) => s + a, 0));
  if (diff !== 0) {
    let largest = 0;
    result.forEach((a, i) => { if (Math.abs(a) > Math.abs(result[largest])) largest = i; });
    result[largest] = round2_(result[largest] + diff);
  }
  return result;
}

// Moves every line of a purchase to another category from the Categories sheet.
function setCategory_(id, category) {
  if (!id) return { ok: false, error: "bad_receipt" };
  const known = rows_(sheet_("Categories"), 3).some((r) => String(r[0]).trim() === category);
  if (!known) return { ok: false, error: "bad_category" };
  const sheet = sheet_("Items");
  let changed = 0;
  rows_(sheet, ITEM_COLUMNS).forEach((r, i) => {
    if (String(r[14]) !== String(id)) return;
    sheet.getRange(i + 2, 5, 1, 2).setValues([[text_(category), ""]]);
    changed += 1;
  });
  return changed ? { ok: true, changed: changed } : { ok: false, error: "not_found" };
}

function deleteReceipt_(id) {
  if (!id) return { ok: false, error: "bad_receipt" };
  const deleted = deleteRows_(sheet_("Items"), 15, id);
  deleteRows_(sheet_("Receipts"), 1, id);
  return { ok: true, deleted: deleted };
}

function deleteRows_(sheet, column, id) {
  const last = sheet.getLastRow();
  if (last < 2) return 0;
  const values = sheet.getRange(2, column, last - 1, 1).getValues();
  let count = 0;
  for (let i = values.length - 1; i >= 0; i -= 1) {
    if (String(values[i][0]) !== String(id)) continue;
    sheet.deleteRow(i + 2);
    count += 1;
  }
  return count;
}

// ---------- subscriptions ----------

// The sheet is created with the first subscription.
function subscriptionSheet_(create) {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const found = book.getSheetByName("Subscriptions");
  if (found || !create) return found;
  const sheet = book.insertSheet("Subscriptions", book.getSheets().length);
  sheet.getRange(1, 1, 1, SUBSCRIPTION_HEAD.length).setValues([SUBSCRIPTION_HEAD]).setFontWeight("bold");
  sheet.setFrozenRows(1);
  return sheet;
}

function readSubscriptions_() {
  const sheet = subscriptionSheet_(false);
  if (!sheet) return [];
  return rows_(sheet, SUBSCRIPTION_HEAD.length).filter((r) => r[0] !== "").map((r) => ({
    id: String(r[0]), service: String(r[1]), group: String(r[2]), amount: num_(r[3]), currency: String(r[4]), period: String(r[5]),
    next: dateText_(r[6]), status: String(r[7]), last: dateText_(r[8]), previous: num_(r[9]), ron: num_(r[10]), eur: num_(r[11]),
  }));
}

function day_(text) {
  return /^\d{4}-\d{2}-\d{2}$/.test(text || "") ? Utilities.parseDate(text, timeZone_(), "yyyy-MM-dd") : "";
}

function today_() {
  return Utilities.formatDate(new Date(), timeZone_(), "yyyy-MM-dd");
}

// Writes the whole line, so the same request sent twice changes nothing. Status "removed" deletes the line.
function saveSubscription_(sub) {
  if (!sub || !sub.id) return { ok: false, error: "bad_subscription" };
  const sheet = subscriptionSheet_(sub.status !== "removed");
  if (sub.status === "removed") {
    if (sheet) deleteRows_(sheet, 1, sub.id);
    return { ok: true, subscription: null };
  }
  if (!sub.service || !(num_(sub.amount) > 0) || !/^[A-Z]{3}$/.test(sub.currency) ||
    ["monthly", "quarterly", "yearly"].indexOf(sub.period) < 0 || ["active", "cancelled"].indexOf(sub.status) < 0) {
    return { ok: false, error: "bad_subscription" };
  }
  const rates = ratesFor_(today_(), sub.currency, readReceipts_());
  const amount = num_(sub.amount);
  const ron = sub.currency === "RON" ? amount : round2_(amount * rates.ron / rates.own);
  const eur = round2_(amount / rates.own);
  const old = rows_(sheet, SUBSCRIPTION_HEAD.length);
  const index = old.findIndex((r) => String(r[0]) === String(sub.id));
  const line = [
    sub.id, text_(sub.service), text_(sub.group), amount, sub.currency, sub.period, day_(sub.next), sub.status, day_(sub.last),
    num_(sub.previous) || "", ron, eur, index < 0 ? "" : text_(old[index][12]), new Date(),
  ];
  if (index < 0) append_(sheet, [line]);
  else sheet.getRange(index + 2, 1, 1, line.length).setValues([line]);
  return { ok: true, subscription: {
    id: sub.id, service: sub.service, group: sub.group, amount: amount, currency: sub.currency, period: sub.period,
    next: sub.next || "", status: sub.status, last: sub.last || "", previous: num_(sub.previous), ron: ron, eur: eur,
  } };
}

// Run once a day by a time trigger (Triggers in the script editor). One e-mail for everything that is new:
// 3 days before a charge, 14 days before a yearly one, and once when the date has passed without a saved charge.
function sendReminders() {
  const today = today_();
  const news = readSubscriptions_().map((s, i) => ({ s: s, i: i, days: s.next ? Math.round((Date.parse(s.next) - Date.parse(today)) / 86400000) : null }))
    .filter((x) => x.s.status === "active" && x.days !== null && x.days <= (x.s.period === "yearly" ? 14 : 3));
  const sheet = subscriptionSheet_(false);
  const marks = sheet ? rows_(sheet, SUBSCRIPTION_HEAD.length).filter((r) => r[0] !== "").map((r) => String(r[12])) : [];
  const markOf = (x) => x.s.next + (x.days < 0 ? " late" : "");
  const fresh = news.filter((x) => marks[x.i] !== markOf(x));
  if (!fresh.length) return 0;
  const price = (s) => s.amount.toFixed(2) + " " + s.currency + (s.currency === "RON" ? "" : " (" + s.ron.toFixed(2) + " RON)");
  const date = (text) => text.split("-").reverse().join(".");
  const soon = fresh.filter((x) => x.days >= 0).map((x) => "– " + x.s.service + ": " + price(x.s) + ", " + date(x.s.next));
  const late = fresh.filter((x) => x.days < 0).map((x) => "– " + x.s.service + ": " + price(x.s) + ", " + date(x.s.next));
  const body = [
    soon.length ? "Скоро спишут:\n" + soon.join("\n") : "",
    late.length ? "Дата прошла, а списание не записано. Отметьте в приложении, оплачено или отменено:\n" + late.join("\n") : "",
    APP_URL,
  ].filter(String).join("\n\n");
  const subject = "Подписки: " + fresh.map((x) => x.s.service).join(", ");
  MailApp.sendEmail(SpreadsheetApp.getActiveSpreadsheet().getOwner().getEmail(), subject.slice(0, 200), body);
  const ids = rows_(sheet, 1).map((r) => String(r[0]));
  fresh.forEach((x) => { sheet.getRange(ids.indexOf(x.s.id) + 2, 13, 1, 1).setValues([[text_(markOf(x))]]); });
  return fresh.length;
}

// ---------- exchange rates (European Central Bank) ----------

// Rates per 1 EUR on the date, or on the last working day before it: { ron, own }.
function ratesFor_(date, currency, saved) {
  let table = {};
  try {
    table = fetchRates_(date, currency);
  } catch (err) {
    console.warn("ECB: " + err.message);
  }
  if (!table.RON) {
    const known = saved.filter((r) => r.rate > 0).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
    if (known) table.RON = known.rate;
  }
  const own = currency === "EUR" ? 1 : table[currency];
  if (!table.RON || !own) throw new Error("rate_unavailable");
  return { ron: table.RON, own: own };
}

function fetchRates_(date, currency) {
  const key = "ecb-" + date + "-" + currency;
  const cache = CacheService.getScriptCache();
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const from = new Date(Date.parse(date + "T12:00:00Z") - 10 * 86400000).toISOString().slice(0, 10);
  const wanted = currency === "RON" || currency === "EUR" ? "RON" : "RON+" + currency;
  const url = "https://data-api.ecb.europa.eu/service/data/EXR/D." + encodeURIComponent(wanted) +
    ".EUR.SP00.A?startPeriod=" + from + "&endPeriod=" + date + "&format=csvdata&detail=dataonly";
  const response = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) throw new Error("HTTP " + response.getResponseCode());
  const table = parseRates_(response.getContentText());
  if (table.RON) cache.put(key, JSON.stringify(table), 21600);
  return table;
}

function parseRates_(csv) {
  const lines = csv.trim().split(/\r?\n/).map((line) => line.split(","));
  const head = lines.shift();
  const cur = head.indexOf("CURRENCY");
  const day = head.indexOf("TIME_PERIOD");
  const val = head.indexOf("OBS_VALUE");
  const latest = {};
  lines.forEach((line) => {
    const value = Number(line[val]);
    if (value > 0 && (!latest[line[cur]] || latest[line[cur]].day < line[day])) latest[line[cur]] = { day: line[day], value: value };
  });
  const table = {};
  Object.keys(latest).forEach((c) => { table[c] = latest[c].value; });
  return table;
}
