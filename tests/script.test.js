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
      rows, getLastRow: () => rows.length, getMaxRows: () => 1000, insertRowsAfter() {}, deleteRow: (n) => rows.splice(n - 1, 1),
      getRange: (r, c, n, w) => ({
        getValues: () => Array.from({ length: n }, (_, i) => Array.from({ length: w }, (_, j) => rows[r - 1 + i]?.[c - 1 + j] ?? "")),
        setValues: (v) => v.forEach((line, i) => { rows[r - 1 + i] = line.map((x) => (typeof x === "string" && x.startsWith("'") ? x.slice(1) : x)); }),
      }),
    };
  };
  const sheets = { Items: make(), Receipts: make(), Categories: make() };
  sheets.Categories.rows.push(["Еда", "Мясо и рыба, Прочее", ""], ["Другое", "", ""]);
  const urls = [];
  const context = vm.createContext({
    console: { log() {}, warn() {} }, Date,
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: (n) => sheets[n], getSpreadsheetTimeZone: () => "Europe/Bucharest" }), flush() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => CODE }) },
    ContentService: { MimeType: { JSON: "j" }, createTextOutput: (t) => ({ setMimeType: () => t }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put() {} }) },
    Utilities: { formatDate: (d) => d.toISOString().slice(0, 10), parseDate: (t) => new Date(`${t}T00:00:00Z`) },
    UrlFetchApp: { fetch: (u) => { urls.push(u); const r = ecb(); return { getResponseCode: () => r.code, getContentText: () => r.text }; } },
  });
  vm.runInContext(readFileSync("apps-script/Code.gs", "utf8"), context);
  const post = (body) => JSON.parse(context.doPost({ postData: { contents: JSON.stringify({ code: CODE, ...body }) } }));
  return { post, sheets, urls };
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
