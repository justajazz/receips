import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { buildReading, buildAnswer, answer, readReceipts, toAppError, AppError } from "../js/claude.js";
import { DEFAULT_CATEGORIES, receiptSchema, expenseTool } from "../js/prompt.js";
import { createSheet, parseConnection } from "../js/sheet.js";
import { fitSize, slices, frameCount, sharpness, kindOf } from "../js/media.js";
import { claudeCost, addSpend } from "../js/spend.js";
import { renderEntry } from "../js/render.js";

const parts = [{ kind: "image", base64: "AA", label: "File 1" }, { kind: "pdf", base64: "BB", label: "File 2" }];
const client = (...answers) => ({ sent: [], beta: { messages: { create(p) { this.log.push(p); const a = answers.shift(); if (a instanceof Error) throw a; return a; }, log: [] } } });

test("the reading request", () => {
  const p = buildReading({ model: "sonnet", parts, categories: DEFAULT_CATEGORIES });
  assert.equal(p.model, "claude-sonnet-5-6");
  assert.equal(p.fallbacks, "default");
  assert.deepEqual(p.messages[0].content.map((b) => b.type), ["text", "image", "text", "document", "text"]);
  assert.equal(buildReading({ model: "haiku", parts, categories: DEFAULT_CATEGORIES }).fallbacks, undefined);
});
test("every object in the schema is closed", () => {
  const walk = (s) => {
    if (s.type === "object") { assert.equal(s.additionalProperties, false); assert.deepEqual(s.required, Object.keys(s.properties)); Object.values(s.properties).forEach(walk); }
    if (s.items) walk(s.items);
  };
  walk(receiptSchema(DEFAULT_CATEGORIES));
  walk(expenseTool(DEFAULT_CATEGORIES).input_schema);
});
test("the tool loop returns results and keeps Claude's blocks unchanged", async () => {
  const content = [{ type: "thinking", thinking: "", signature: "s" }, { type: "tool_use", id: "t", name: "query_purchases", input: { text: "x" } }];
  const c = client({ stop_reason: "tool_use", content, usage: {} }, { stop_reason: "end_turn", content: [{ type: "text", text: "42" }], usage: {} });
  assert.equal(await answer(c, { messages: [{ role: "user", content: "?" }] }, { query: () => ({ total: 42 }) }), "42");
  const second = c.beta.messages.log[1].messages;
  assert.equal(second[1].content, content);
  assert.deepEqual(second[2].content[0], { type: "tool_result", tool_use_id: "t", content: '{"total":42}' });
});
test("stops and errors become codes", async () => {
  await assert.rejects(readReceipts(client({ stop_reason: "refusal", content: [] }), {}), { code: "refusal" });
  await assert.rejects(readReceipts(client({ stop_reason: "schema_enforcement_failed", content: [] }), {}), { code: "bad_json" });
  assert.equal(toAppError({ status: 401 }).code, "auth");
  assert.equal(toAppError({ status: 529 }).code, "overloaded");
  assert.equal(toAppError(new AppError("limit")).code, "limit");
});
test("the connection text in any order", () => {
  const url = "https://script.google.com/macros/s/AKfy-c_b/exec";
  const code = "0123456789abcdef0123456789abcdef";
  assert.deepEqual(parseConnection(`${code}\n${url}`), { url, code });
  assert.deepEqual(parseConnection("hello"), { url: "", code: "" });
});
test("the sheet client", async () => {
  const reply = (text) => createSheet({ url: "u", code: "c", fetch: async () => ({ text: async () => text }) });
  assert.equal((await reply('{"ok":true}').load()).ok, true);
  await assert.rejects(reply('{"ok":false,"error":"bad_code"}').load(), { code: "bad_code" });
  await assert.rejects(reply("<html>").load(), { code: "sheet_page" });
  await assert.rejects(createSheet({ url: "", code: "", fetch: async () => {} }).load(), { code: "no_sheet" });
});
test("image sizes and slices", () => {
  const { w, h } = fitSize(4032, 3024);
  assert.ok(w <= 2576 && Math.ceil(w / 28) * Math.ceil(h / 28) <= 4784);
  assert.equal(slices(3000, 4000).length, 1);
  assert.equal(slices(3000, 4000, { detail: true }).length, 2);
  const cut = slices(1000, 6000);
  assert.ok(cut.length > 2 && cut[0].y === 0 && cut.at(-1).y + cut.at(-1).h === 6000);
  cut.slice(1).forEach((s, i) => assert.ok(s.y < cut[i].y + cut[i].h, "pieces overlap"));
});
test("video frames", () => {
  assert.deepEqual([1, 5, 60].map(frameCount), [3, 5, 12]);
  assert.equal(sharpness(new Float32Array(100).fill(5), 10, 10), 0);
  assert.equal(kindOf({ type: "", name: "a.MOV" }), "video");
  assert.equal(kindOf({ type: "text/plain", name: "a.txt" }), null);
});
test("spending", () => {
  assert.equal(claudeCost({ input_tokens: 1e6, output_tokens: 1e5 }, "claude-sonnet-5-6"), 3);
  assert.equal(addSpend({ month: "2026-11", usd: 2 }, 1, "2026-12").previous.usd, 2);
});
test("text from receipts is escaped", () => {
  const html = renderEntry({ id: "1", kind: "question", question: "<img src=x onerror=1>", status: "done" });
  assert.ok(!html.includes("<img src=x"));
});
test("the service worker lists every module and its version is current", () => {
  const sw = readFileSync("sw.js", "utf8");
  for (const f of readdirSync("js")) assert.ok(sw.includes(`"js/${f}"`), f);
  const before = sw.match(/CACHE_VERSION = "(.+)"/)[1];
  execFileSync("node", ["tools/stamp-sw.mjs"]);
  assert.equal(readFileSync("sw.js", "utf8").match(/CACHE_VERSION = "(.+)"/)[1], before, "run node tools/stamp-sw.mjs");
});
test("the page is tied to the window, not to dvh, so the header stays on screen", () => {
  const css = readFileSync("css/app.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.ok(!css.includes("dvh"));
  assert.match(css, /body \{ position: fixed; inset: 0; overflow: hidden; \}/);
});
test("a typed purchase is taken in one request", async () => {
  const input = { expenses: [{ what: "Такси" }] };
  const c = client({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "t", name: "add_expenses", input }], usage: {} });
  const got = [];
  assert.equal(await answer(c, { messages: [] }, { add: (x) => got.push(x) }), "");
  assert.deepEqual([got, c.beta.messages.log.length], [[input], 1]);
});
test("a purchase that cannot be saved goes back to Claude", async () => {
  const c = client({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "t", name: "add_expenses", input: {} }], usage: {} },
    { stop_reason: "end_turn", content: [{ type: "text", text: "Сколько стоило такси?" }], usage: {} });
  assert.equal(await answer(c, { messages: [] }, { add: () => { throw new Error("no amount"); } }), "Сколько стоило такси?");
  assert.equal(c.beta.messages.log[1].messages[1].content[0].is_error, true);
});
test("requests carry the categories and today's date", () => {
  const p = buildAnswer({ model: "sonnet", question: "?", history: [], context: {}, categories: DEFAULT_CATEGORIES });
  assert.deepEqual(p.tools.map((t) => t.name), ["query_purchases", "add_expenses"]);
  assert.ok(p.system.includes("Транспорт"));
  assert.ok(buildReading({ model: "sonnet", parts, categories: DEFAULT_CATEGORIES, today: "2026-12-31" }).messages[0].content.at(-1).text.includes("2026-12-31"));
});
test("cards: an unclear category, a question about a similar purchase, a mark", () => {
  const data = { store: "E-Fum", date: "2026-12-30", time: "14:34", currency: "RON", total: 81, check: "No receipt", noReceipt: true, categoryUnclear: true, items: [{ ru: "Покупка", ro: "E-Fum", category: "Другое", amount: 81 }] };
  const card = (item) => renderEntry({ id: "1", kind: "receipt", status: "done", receipts: [item] }, ["Табак", "<b>"]);
  const saved = card({ data, result: { status: "saved", id: "x", ron: 81, eur: 15 } });
  assert.ok(saved.includes('data-key="Табак"') && saved.includes("No receipt") && !saved.includes("Check:") && !saved.includes("<b>\""));
  const asked = card({ data, result: null, similar: [{ id: "t", name: "<i>", date: "2026-12-30", ron: 80, eur: 15 }] });
  assert.ok(asked.includes('data-key="replace"') && asked.includes('data-key="both"') && !asked.includes("<i>"));
});
