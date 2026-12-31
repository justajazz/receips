// Runs apps-script/Code.gs against a small fake spreadsheet.
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const CODE = "0123456789abcdef0123456789abcdef";
const CSV = "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE\nk,D,RON,EUR,SP00,A,2026-12-23,5.1\nk,D,RON,EUR,SP00,A,2026-12-24,5.0\nk,D,HUF,EUR,SP00,A,2026-12-24,400\n";

function load({ ecb = () => ({ code: 200, text: CSV }) } = {}) {
  const make = () => {
    const rows = [["head"]];
    return {
      rows, getLastRow: () => rows.length, getMaxRows: () => 1000, insertRowsAfter() {}, setFrozenRows() {}, deleteRow: (n) => rows.splice(n - 1, 1),
      getRange: (r, c, n, w) => ({
        getValues: () => Array.from({ length: n }, (_, i) => Array.from({ length: w }, (_, j) => rows[r - 1 + i]?.[c - 1 + j] ?? "")),
        setValues(v) { v.forEach((line, i) => { const row = (rows[r - 1 + i] ??= []); line.forEach((x, j) => { row[c - 1 + j] = typeof x === "string" && x.startsWith("'") ? x.slice(1) : x; }); }); return this; },
        setFontWeight() { return this; },
      }),
    };
  };
  const sheets = { Items: make(), Receipts: make(), Categories: make() };
  sheets.Categories.rows.push(["Еда", "Мясо и рыба, Прочее", ""], ["Другое", "", ""]);
  const urls = [];
  const mails = [];
  const context = vm.createContext({
    console: { log() {}, warn() {} }, Date,
    MailApp: { sendEmail: (...a) => mails.push(a) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: (n) => sheets[n] ?? null, getSheets: () => Object.values(sheets), insertSheet: (n) => (sheets[n] = make()), getOwner: () => ({ getEmail: () => "owner@example.com" }), getSpreadsheetTimeZone: () => "Europe/Bucharest" }), flush() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => CODE }) },
    ContentService: { MimeType: { JSON: "j" }, createTextOutput: (t) => ({ setMimeType: () => t }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put() {} }) },
    Utilities: { formatDate: (d) => d.toISOString().slice(0, 10), parseDate: (t) => new Date(`${t}T00:00:00Z`) },
    UrlFetchApp: { fetch: (u) => { urls.push(u); const r = ecb(); return { getResponseCode: () => r.code, getContentText: () => r.text }; } },
  });
  vm.runInContext(readFileSync("apps-script/Code.gs", "utf8"), context);
  const post = (body) => JSON.parse(context.doPost({ postData: { contents: JSON.stringify({ code: CODE, ...body }) } }));
  return { post, sheets, urls, mails, remind: (day) => { context.today_ = () => day; return context.sendReminders(); } };
}
const receipt = (over = {}) => ({ id: "a-1", store: "Lidl", date: "2026-12-27", time: "10:00", currency: "RON", total: 10, check: "", items: [{ ro: "=1+1", ru: "Хлеб", category: "Еда", subcategory: "", qty: 1, unit: "pcs", unitPrice: 3.33, discount: 0, amount: 3.33 }, { ro: "B", ru: "Б", category: "Еда", subcategory: "", qty: 1, unit: "pcs", unitPrice: 6.67, discount: 0, amount: 6.67 }], ...over });

test("a wrong code is refused", () => {
  const { post, sheets } = load();
  assert.equal(post({ code: "x", action: "data" }).error, "bad_code");
  assert.equal(post({ code: "x", action: "save", receipt: receipt() }).error, "bad_code");
  assert.equal(sheets.Items.rows.length, 1);
});
test("saves with the last rate before the date", () => {
  const { post, sheets } = load();
  const r = post({ action: "save", receipt: receipt() });
  assert.deepEqual([r.status, r.receipt.rate, r.receipt.ron, r.receipt.eur], ["saved", 5, 10, 2]);
  assert.equal(sheets.Items.rows.length, 3);
  assert.equal(sheets.Items.rows[1][2], "=1+1", "written as text through an apostrophe");
  const eur = sheets.Items.rows.slice(1).map((x) => x[13]);
  assert.equal((eur[0] + eur[1]).toFixed(2), "2.00");
});
test("the same id and a duplicate are not written twice", () => {
  const { post, sheets } = load();
  post({ action: "save", receipt: receipt() });
  assert.equal(post({ action: "save", receipt: receipt() }).status, "saved");
  assert.equal(post({ action: "save", receipt: receipt({ id: "b-1" }) }).status, "duplicate");
  assert.equal(post({ action: "save", receipt: receipt({ id: "c-1", time: "18:00" }) }).status, "saved");
  assert.equal(sheets.Receipts.rows.length, 3);
});
test("euro and a third currency", () => {
  const { post, urls } = load();
  const eur = post({ action: "save", receipt: receipt({ currency: "EUR" }) }).receipt;
  assert.deepEqual([eur.ron, eur.eur], [50, 10]);
  const huf = post({ action: "save", receipt: receipt({ id: "h", currency: "HUF", total: 4000, items: [{ ro: "A", ru: "А", amount: 4000 }] }) }).receipt;
  assert.deepEqual([huf.ron, huf.eur], [50, 10]);
  assert.ok(urls[1].includes("RON%2BHUF"));
});
test("no rate: nothing is written", () => {
  const { post, sheets } = load({ ecb: () => ({ code: 500, text: "" }) });
  assert.equal(post({ action: "save", receipt: receipt() }).error, "rate_unavailable");
  assert.equal(sheets.Items.rows.length, 1);
});
test("data and delete", () => {
  const { post, sheets } = load();
  post({ action: "save", receipt: receipt() });
  const d = post({ action: "data" });
  assert.deepEqual([d.items.length, d.receipts[0].date, d.categories[0].subcategories], [2, "2026-12-27", ["Мясо и рыба", "Прочее"]]);
  assert.equal(post({ action: "delete", id: "a-1" }).deleted, 2);
  assert.deepEqual([sheets.Items.rows.length, sheets.Receipts.rows.length], [1, 1]);
});
test("typed purchases are saved even when the same one exists", () => {
  const { post, sheets } = load();
  const bus = (id) => receipt({ id, time: "", check: "No receipt" });
  post({ action: "save", receipt: bus("a-1"), force: true });
  assert.equal(post({ action: "save", receipt: bus("b-1"), force: true }).status, "saved");
  assert.equal(sheets.Receipts.rows.length, 3);
});
test("a receipt replaces the purchase added without one", () => {
  const { post, sheets } = load();
  post({ action: "save", receipt: receipt({ id: "typed", time: "", check: "No receipt" }) });
  assert.equal(post({ action: "save", receipt: receipt() }).status, "duplicate");
  const body = { action: "save", receipt: receipt(), ignore: ["typed"], replaces: "typed" };
  assert.equal(post(body).status, "saved");
  assert.equal(post(body).status, "saved", "sent again after a lost answer");
  assert.deepEqual(sheets.Receipts.rows.slice(1).map((r) => r[0]), ["a-1"]);
  assert.deepEqual(sheets.Items.rows.slice(1).map((r) => r[14]), ["a-1", "a-1"]);
});
test("keep both saves next to the purchase without a receipt, but not twice", () => {
  const { post, sheets } = load();
  post({ action: "save", receipt: receipt({ id: "typed", time: "", check: "No receipt" }) });
  assert.equal(post({ action: "save", receipt: receipt(), ignore: ["typed"] }).status, "saved");
  assert.equal(post({ action: "save", receipt: receipt({ id: "again" }), ignore: ["typed"] }).status, "duplicate");
  assert.equal(sheets.Receipts.rows.length, 3);
});
test("a failed rate keeps the purchase that was to be replaced", () => {
  const { post, sheets } = load({ ecb: () => ({ code: 500, text: "" }) });
  sheets.Receipts.rows.push(["typed", "2026-12-27"]);
  assert.equal(post({ action: "save", receipt: receipt(), ignore: ["typed"], replaces: "typed" }).error, "rate_unavailable");
  assert.equal(sheets.Receipts.rows.length, 2);
});
test("the category of a purchase is changed", () => {
  const { post, sheets } = load();
  post({ action: "save", receipt: receipt() });
  post({ action: "save", receipt: receipt({ id: "b-1", date: "2026-12-26" }) });
  assert.equal(post({ action: "category", id: "b-1", category: "Другое" }).changed, 2);
  assert.deepEqual(sheets.Items.rows.slice(1).map((r) => r[4]), ["Еда", "Еда", "Другое", "Другое"]);
  assert.equal(sheets.Items.rows[3][3], "Хлеб", "the other columns stay");
  assert.equal(post({ action: "category", id: "b-1", category: "X" }).error, "bad_category");
  assert.equal(post({ action: "category", id: "zz", category: "Еда" }).error, "not_found");
});
const subscription = (over = {}) => ({ id: "s1", service: "=Adobe", group: "Сервисы и программы", amount: 60, currency: "EUR", period: "monthly", next: "2027-01-12", status: "active", last: "2026-12-12", previous: 50, ...over });
test("a subscription is added, updated and removed", () => {
  const { post, sheets } = load();
  assert.deepEqual(post({ action: "data" }).subscriptions, []);
  const r = post({ action: "subscription", subscription: subscription() }).subscription;
  assert.deepEqual([r.ron, r.eur, r.next, r.service], [300, 60, "2027-01-12", "=Adobe"]);
  post({ action: "subscription", subscription: subscription({ status: "cancelled" }) });
  const saved = post({ action: "data" }).subscriptions;
  assert.deepEqual([saved.length, saved[0].status, saved[0].next, saved[0].last, saved[0].previous], [1, "cancelled", "2027-01-12", "2026-12-12", 50]);
  for (const bad of [{ amount: 0 }, { period: "x" }, { status: "x" }, { service: "" }, { id: "" }]) assert.equal(post({ action: "subscription", subscription: subscription(bad) }).error, "bad_subscription");
  post({ action: "subscription", subscription: subscription({ status: "removed" }) });
  assert.equal(sheets.Subscriptions.rows.length, 1);
});
test("reminders: 3 and 14 days before, once each, and once when the date has passed", () => {
  const { post, mails, remind } = load();
  assert.equal(remind("2027-01-01"), 0, "no sheet yet");
  post({ action: "subscription", subscription: subscription({ service: "Adobe" }) });
  post({ action: "subscription", subscription: subscription({ id: "s2", service: "Domain", period: "yearly", next: "2027-01-20" }) });
  post({ action: "subscription", subscription: subscription({ id: "s3", service: "Old", status: "cancelled" }) });
  assert.deepEqual([remind("2027-01-05"), remind("2027-01-06"), remind("2027-01-07"), remind("2027-01-09"), remind("2027-01-12"), remind("2027-01-13"), remind("2027-01-14")], [0, 1, 0, 1, 0, 1, 0]);
  assert.deepEqual(mails.map((m) => m[1]), ["Подписки: Domain", "Подписки: Adobe", "Подписки: Adobe"]);
  assert.equal(mails[0][0], "owner@example.com");
  assert.ok(mails[2][2].includes("не записано") && mails[1][2].includes("60.00 EUR (300.00 RON), 12.01.2027"));
  post({ action: "subscription", subscription: subscription({ service: "Adobe", next: "2027-02-12" }) });
  assert.equal(remind("2027-02-09"), 2, "the next month is a new reminder, and the domain is late");
  assert.ok(mails[3][2].includes("Скоро спишут:\n– Adobe") && mails[3][2].includes("Domain"));
  assert.equal(remind("2027-02-10"), 0);
});
