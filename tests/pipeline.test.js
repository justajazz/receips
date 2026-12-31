import test from "node:test";
import assert from "node:assert/strict";
import { processReceipts, needsChoice } from "../js/pipeline.js";
import { AppError } from "../js/claude.js";
import { DEFAULT_CATEGORIES } from "../js/prompt.js";

const raw = (total) => ({ problem: "", receipts: [{ store: "Lidl", date: "2026-12-27", time: "", currency: "RON", receipt_discount: 0, total, items: [{ name_original: "A", name_ru: "А", quantity: 1, unit: "pcs", unit_price: 10, discount: 0, amount: 10, category: "Еда", subcategory: "" }] }] });
function setup(over = {}) {
  const calls = { read: 0, save: 0, detail: [] };
  const deps = {
    prepare: async (f, { detail }) => { calls.detail.push(detail); return []; },
    read: async () => { calls.read += 1; return raw(10); },
    save: async (receipt) => { calls.save += 1; return { status: "saved", receipt: { id: receipt.id, ron: 10, eur: 2 } }; },
    comment: async () => "ok", similar: async () => [], store: async () => {}, today: () => "2026-12-28", categories: () => DEFAULT_CATEGORIES, ...over,
  };
  return { calls, deps, entry: { id: "e", files: [{}], note: "", status: "queued" } };
}

test("reads, saves and comments", async () => {
  const { calls, deps, entry } = setup();
  await processReceipts(entry, deps);
  assert.equal(entry.status, "done");
  assert.equal(entry.comment, "ok");
  assert.deepEqual([calls.read, calls.save, entry.files.length], [1, 1, 0]);
});
test("sums that do not fit cause one closer reading", async () => {
  let n = 0;
  const { calls, deps, entry } = setup({ read: async () => raw(n++ ? 10 : 12) });
  await processReceipts(entry, deps);
  assert.deepEqual(calls.detail, [false, true]);
  assert.equal(entry.receipts[0].data.check, "");
});
test("a lost connection while saving does not pay for reading again", async () => {
  let down = true;
  const { calls, deps, entry } = setup();
  const save = deps.save;
  deps.save = async (r) => { if (down) throw new AppError("network"); return save(r); };
  await processReceipts(entry, deps);
  assert.equal(entry.status, "waiting");
  down = false;
  await processReceipts(entry, deps);
  assert.equal(entry.status, "done");
  assert.equal(calls.read, 1);
});
test("a wrong key fails and keeps the files", async () => {
  const { deps, entry } = setup({ read: async () => { throw new AppError("auth"); } });
  await processReceipts(entry, deps);
  assert.deepEqual([entry.status, entry.error, entry.files.length], ["failed", "auth", 1]);
});
test("no receipt in the photo", async () => {
  const { calls, deps, entry } = setup({ read: async () => ({ receipts: [], problem: "Это кот." }) });
  await processReceipts(entry, deps);
  assert.deepEqual([entry.status, entry.problem, calls.save], ["unreadable", "Это кот.", 0]);
});
test("a failed comment does not spoil a saved receipt", async () => {
  const { deps, entry } = setup({ comment: async () => { throw new Error("x"); } });
  await processReceipts(entry, deps);
  assert.equal(entry.status, "done");
});
const typedBefore = { id: "typed", name: "Такси", date: "2026-12-27", ron: 11, eur: 2.2 };
test("a receipt like a purchase without one waits for the choice", async () => {
  const options = [];
  const { calls, deps, entry } = setup({ similar: async () => [typedBefore] });
  const save = deps.save;
  deps.save = async (r, o) => { options.push(o); return save(r); };
  await processReceipts(entry, deps);
  assert.deepEqual([entry.status, calls.save, entry.comment, needsChoice(entry.receipts[0])], ["done", 0, undefined, true]);
  entry.receipts[0].choice = "replace";
  await processReceipts(entry, deps);
  assert.deepEqual(options, [{ ignore: ["typed"], replaces: "typed" }]);
  assert.deepEqual([calls.read, calls.save, entry.comment, needsChoice(entry.receipts[0])], [1, 1, "ok", false]);
});
test("keep both does not replace anything", async () => {
  let options;
  const { deps, entry } = setup({ similar: async () => [typedBefore], save: async (r, o) => { options = o; return { status: "saved", receipt: { id: r.id } }; } });
  await processReceipts(entry, deps);
  entry.receipts[0].choice = "both";
  await processReceipts(entry, deps);
  assert.deepEqual(options, { ignore: ["typed"] });
});
test("a typed purchase is saved without reading and without a question", async () => {
  let options;
  const { calls, deps } = setup({ similar: async () => { throw new Error("not asked"); }, save: async (r, o) => { options = o; return { status: "saved", receipt: { id: r.id } }; } });
  const entry = { id: "e", kind: "question", receipts: [{ data: { id: "e-1" }, result: null, typed: true }] };
  await processReceipts(entry, deps);
  assert.deepEqual([entry.status, calls.read, options], ["done", 0, { force: true }]);
});
