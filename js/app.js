// Wires the screen to the modules.
import { loadSettings, saveSettings, isReady, mask } from "./settings.js";
import { openDb } from "./storage.js";
import { createSheet, parseConnection } from "./sheet.js";
import { AppError, isTemporary, toAppError, buildReading, buildComment, buildAnswer, readReceipts, comment, answer } from "./claude.js";
import { DEFAULT_CATEGORIES } from "./prompt.js";
import { processReceipts, needsChoice, needsPeriod, listSubscription } from "./pipeline.js";
import { normalizeReceipt, expensesToRaw, findSimilar, isRegular } from "./receipt.js";
import { updateSub, addPeriod, settlePeriods, findCharge, hasTwin, otherServices, paidExpense, subsReport, subsContext } from "./subs.js";
import { prepareFiles, takeFile, pickFiles } from "./media.js";
import { commentData, monthReport, monthOf, shiftMonth, queryPurchases } from "./stats.js";
import { claudeCost, loadSpend, recordSpend, formatUsd } from "./spend.js";
import { renderEntry, renderStats, renderMonth, renderSubs, renderSubsLine, errorText, monthName, esc } from "./render.js";
import { createDemoClient, createDemoSheet } from "./demo.js";
import { icon } from "./icons.js";

const $ = (id) => document.getElementById(id);
const SDK_URL = "https://esm.sh/@anthropic-ai/sdk@1.14.0";
const FEED_LIMIT = 60;
const OPEN = new Set(["queued", "waiting", "reading", "saving", "thinking"]);

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const state = {
  settings: loadSettings(), db: null, sheet: null, client: null, entries: [], data: null, pending: [], month: monthOf(today()), running: false,
};

// ---------- services ----------

function connect() {
  const s = state.settings;
  state.client = null;
  state.sheet = s.demo ? createDemoSheet(today()) : createSheet({ url: s.sheetUrl, code: s.sheetCode });
}

async function claude() {
  const s = state.settings;
  if (!s.demo && loadSpend(monthOf(today())).usd >= s.monthlyLimit) throw new AppError("limit");
  if (!state.client) {
    if (s.demo) state.client = createDemoClient(today());
    else {
      let sdk;
      try {
        sdk = await import(SDK_URL);
      } catch {
        throw new AppError("network");
      }
      state.client = new sdk.default({ apiKey: s.claudeKey, dangerouslyAllowBrowser: true, maxRetries: 1 });
    }
  }
  return state.client;
}

const onUsage = (usage, model) => { if (!state.settings.demo) recordSpend(claudeCost(usage, model), monthOf(today())); };
const categories = () => (state.data?.categories?.length ? state.data.categories : DEFAULT_CATEGORIES);

async function refresh() {
  state.data = await state.sheet.load();
  await state.db.putCache("data", state.data);
  drawMonth();
  if (!$("stats").hidden) drawStats();
  if (!$("subs").hidden) drawSubs();
}

const knownSubs = () => (state.data?.subscriptions ?? []).map(({ service, period, amount, currency }) => ({ service, period, amount, currency }));

// Writes a line of the list of subscriptions and keeps the copy on the phone in step.
async function writeSub(sub) {
  const reply = await state.sheet.saveSubscription(sub);
  const rest = (state.data.subscriptions ?? []).filter((s) => s.id !== sub.id);
  state.data.subscriptions = sub.status === "removed" ? rest : [...rest, reply.subscription];
  await state.db.putCache("data", state.data);
  drawMonth();
  if (!$("subs").hidden) drawSubs();
  return reply.subscription;
}

// ---------- queue ----------

const deps = {
  prepare: prepareFiles,
  read: async (parts, { recheck, note }) => readReceipts(await claude(), buildReading({ model: state.settings.model, parts, categories: categories(), today: today(), subscriptions: knownSubs(), note, recheck }), { onUsage }),
  similar: async (receipt) => {
    await refresh();
    return findSimilar(receipt, state.data);
  },
  save: async (receipt, options) => {
    const others = otherServices(receipt, state.data?.receipts ?? []);
    const reply = await state.sheet.save(receipt, others.length ? { ...options, ignore: [...(options.ignore ?? []), ...others] } : options);
    if (options.replaces && reply.status === "saved") await markReplaced(options.replaces);
    return reply;
  },
  subscribe: async (receipt) => {
    if (!state.data) await refresh();
    const change = updateSub(receipt, state.data.subscriptions ?? []);
    if (change.sub) change.sub = await writeSub(change.sub);
    return change;
  },
  comment: async (ids) => {
    await refresh();
    return comment(await claude(), buildComment({ model: state.settings.model, data: commentData(state.data, ids, today()) }), { onUsage });
  },
  store: async (entry) => { await state.db.putEntry(entry); draw(entry); },
  today,
  categories,
};

// The card of a purchase that a receipt has replaced must not offer Delete any more.
async function markReplaced(id) {
  for (const entry of state.entries) {
    const item = entry.receipts?.find((r) => r.result?.id === id);
    if (!item) continue;
    Object.assign(item, { removed: true, replaced: true });
    await deps.store(entry);
  }
}

function recentlySaved() {
  return state.entries.filter((e) => e.kind === "question" && e.receipts).slice(-4).flatMap((e) =>
    e.receipts.filter((r) => r.result && !r.removed).map((r) => ({
      message: e.question, what: r.data.items[0].ru, amount: r.data.total, currency: r.data.currency, date: r.data.date,
    })));
}

// A typed message: a question to the spreadsheet, or a purchase to save.
async function processQuestion(entry) {
  Object.assign(entry, { status: "thinking", error: null });
  await deps.store(entry);
  try {
    await refresh();
    const history = state.entries.filter((e) => e.answer && e.createdAt < entry.createdAt).slice(-4).map(({ question, answer: text }) => ({ question, answer: text }));
    const dates = state.data.items.map((i) => i.date).sort();
    const context = {
      today: today(), first_purchase: dates[0] ?? null, last_purchase: dates.at(-1) ?? null,
      categories: categories().map((c) => c.name), stores: [...new Set(state.data.items.map((i) => i.store))].filter(Boolean).slice(0, 60),
      recently_saved: recentlySaved(),
      subscriptions: subsContext(state.data, today()),
    };
    entry.answer = await answer(await claude(), buildAnswer({ model: state.settings.model, question: entry.question, history, context, categories: categories() }), {
      onUsage,
      query: (args) => queryPurchases(state.data.items, args),
      add: (input) => {
        entry.receipts = expensesToRaw(input).map((raw, i) => ({
          data: normalizeReceipt(raw, { id: `${entry.id}-${i + 1}`, today: today(), categories: categories() }).receipt, result: null, typed: true,
        }));
      },
    });
    entry.status = entry.receipts ? "saving" : "done";
  } catch (err) {
    const error = toAppError(err);
    Object.assign(entry, { status: isTemporary(error) ? "waiting" : "failed", error: error.code });
  }
  await deps.store(entry);
}

// One at a time, oldest first. Stops at the first entry that has to wait.
async function runQueue() {
  if (state.running || !isReady(state.settings)) return;
  state.running = true;
  try {
    for (;;) {
      const entry = state.entries.find((e) => OPEN.has(e.status));
      if (!entry) break;
      if (entry.kind === "question" && !entry.receipts) await processQuestion(entry);
      else {
        await processReceipts(entry, deps);
        // A comment loads the new totals by itself; without one they are loaded here.
        if (entry.status === "done" && !entry.comment) await refresh().catch(() => {});
      }
      if (entry.status === "waiting") break;
    }
  } finally {
    state.running = false;
  }
}

async function addEntry(fields) {
  const entry = { id: crypto.randomUUID(), createdAt: Date.now(), status: "queued", error: null, ...fields };
  state.entries.push(entry);
  await deps.store(entry);
  $("feed").scrollTop = $("feed").scrollHeight;
  runQueue();
}

// ---------- files and text ----------

async function addFiles(list) {
  if (!list.length) return;
  const taken = [];
  for (const file of list) {
    try {
      taken.push(await takeFile(file));
    } catch (err) {
      toast(errorText(toAppError(err).code));
    }
  }
  if (!taken.length) return;
  if (state.settings.sendNow) {
    // Text typed before the photo was chosen is a note to it.
    const note = $("input").value.trim();
    $("input").value = "";
    grow();
    return sendFiles(taken, note);
  }
  state.pending.push(...taken);
  drawPending();
}

const sendFiles = (files, note) => addEntry({
  kind: "receipt", note, thumbs: files.map((f) => f.thumb), files: files.map(({ kind, name, blob }) => ({ kind, name, blob })),
});

async function send() {
  const text = $("input").value.trim();
  const files = state.pending;
  if (!text && !files.length) return;
  $("input").value = "";
  grow();
  state.pending = [];
  drawPending();
  if (files.length) await sendFiles(files, text);
  else await addEntry({ kind: "question", question: text });
}

function drawPending() {
  $("pending").hidden = !state.pending.length;
  $("pending").innerHTML = state.pending.map((f, i) =>
    `<span class="pending-file">${f.thumb ? `<img src="${esc(f.thumb)}" alt="">` : icon("file")}<button data-index="${i}" aria-label="Remove">${icon("close")}</button></span>`).join("");
}

// ---------- drawing ----------

const view = (entry) => renderEntry(entry, categories().map((c) => c.name));

function drawFeed() {
  const ready = isReady(state.settings);
  $("composer").hidden = !ready;
  $("demo-badge").hidden = !state.settings.demo;
  drawMonth();
  $("feed").innerHTML = !ready
    ? `<div class="empty glass"><p><b>Send a photo of a receipt.</b><br>It goes to your spreadsheet by itself.</p><button class="btn primary wide" data-action="open-settings">Connect</button><button class="btn" data-action="demo-on">Try demo</button></div>`
    : state.entries.length ? state.entries.slice(-FEED_LIMIT).map(view).join("")
      : `<div class="empty"><p>Send a photo, a screenshot, a video or a PDF of a receipt.<br>No receipt? Type it: «такси 30 лей».<br>Or ask: «сколько ушло на еду в этом месяце?»</p></div>`;
  $("feed").scrollTop = $("feed").scrollHeight;
}

function draw(entry) {
  const old = $("feed").querySelector(`[data-id="${CSS.escape(entry.id)}"]`);
  if (!old) return drawFeed();
  const feed = $("feed");
  const atEnd = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
  const open = old.querySelector("details")?.open;
  old.outerHTML = view(entry);
  if (open) feed.querySelector(`[data-id="${CSS.escape(entry.id)}"] details`)?.setAttribute("open", "");
  if (atEnd) feed.scrollTop = feed.scrollHeight;
}

function drawMonth() {
  $("month").hidden = !isReady(state.settings) || !state.data;
  $("subs-line").hidden = $("month").hidden;
  if (!state.data) return;
  $("month").innerHTML = renderMonth(monthReport(state.data, monthOf(today())));
  $("subs-line").innerHTML = renderSubsLine(subsReport(state.data, today()));
}

function drawSubs() {
  $("subs-body").innerHTML = state.data ? renderSubs(subsReport(state.data, today()), state.settings.currency) : `<p class="empty">Loading…</p>`;
}

function drawStats() {
  $("stats-body").innerHTML = state.data
    ? renderStats(monthReport(state.data, state.month), state.settings.currency, { canGoNext: state.month < monthOf(today()) })
    : `<p class="empty">Loading…</p>`;
}

function drawSettings() {
  const s = state.settings;
  const spend = loadSpend(monthOf(today()));
  $("key-now").textContent = mask(s.claudeKey);
  $("sheet-now").textContent = s.sheetUrl && s.sheetCode ? "connected" : "not connected";
  $("model").value = s.model;
  $("limit").value = s.monthlyLimit;
  $("send-now").checked = s.sendNow;
  $("demo").checked = s.demo;
  $("spend").textContent = `Claude this month: about ${formatUsd(spend.usd)}${spend.previous ? `. ${monthName(spend.previous.month)}: ${formatUsd(spend.previous.usd)}` : ""}`;
}

let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 3500);
}

const grow = () => { const el = $("input"); el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 140)}px`; };

// ---------- actions ----------

// The deleted charge must not stay the last one in the list of subscriptions.
async function undoSubscription(item) {
  const now = item.listed && (state.data?.subscriptions ?? []).find((s) => s.id === item.subId);
  if (!now || now.last !== item.data.date || hasTwin(item.data, item.result.id, state.data.receipts)) return;
  await writeSub(item.before ?? { ...now, status: "removed" });
}

async function removeReceipt(entry, id) {
  if (!confirm("Delete this receipt from the spreadsheet?")) return;
  try {
    await state.sheet.remove(id);
    entry.receipts.find((r) => r.result?.id === id).removed = true;
    await deps.store(entry);
    await undoSubscription(entry.receipts.find((r) => r.result?.id === id));
    await refresh();
  } catch (err) {
    toast(errorText(toAppError(err).code));
  }
}

async function chooseCategory(entry, id, category) {
  const item = entry.receipts.find((r) => r.result?.id === id);
  try {
    await state.sheet.setCategory(id, category);
    item.data.items.forEach((i) => Object.assign(i, { category, subcategory: "" }));
    item.data.categoryUnclear = false;
    if (isRegular(category)) item.data.sub = { service: item.data.store || item.data.items[0].ru, period: "unclear", next: "", announced: false };
    if (needsPeriod(item)) await listSubscription(item, deps);
    await deps.store(entry);
    await refresh();
  } catch (err) {
    toast(errorText(toAppError(err).code));
  }
}

// The answer to "is it the purchase you added without a receipt?"
async function chooseSimilar(entry, index, choice) {
  const item = entry.receipts[index];
  if (!item || !needsChoice(item)) return;
  item.choice = choice;
  Object.assign(entry, { status: "queued", error: null });
  await deps.store(entry);
  runQueue();
}

// The answer to "how often is it charged?"
async function choosePeriod(entry, index, period) {
  const item = entry.receipts[index];
  if (!item || !needsPeriod(item)) return;
  if (period === "once") {
    if (item.data.sub.announced) item.removed = true;
    item.data.sub = null;
  } else {
    item.data.sub.period = period;
    try {
      await listSubscription(item, deps);
      settlePeriods(entry.receipts);
      for (const other of entry.receipts) if (needsPeriod(other) && other.data.sub.period !== "unclear") await listSubscription(other, deps);
    } catch (err) {
      if (!item.listed) item.data.sub.period = "unclear";
      toast(errorText(toAppError(err).code));
    }
  }
  await deps.store(entry);
}

// "Paid" on the page: the charge goes through the same queue as a typed purchase, without a request to Claude.
// If that charge is already in the spreadsheet, only the list is moved on. Returns the text for the person.
async function markPaid(sub) {
  await refresh().catch(() => {});
  const charge = findCharge(sub, state.data.receipts);
  if (charge) {
    await writeSub({ ...sub, last: charge.date, next: addPeriod(charge.date, sub.period) });
    return "this payment is already saved";
  }
  const key = `paid-${sub.id}-${sub.next}`;
  const same = state.entries.find((e) => e.id === key);
  if (same && !same.receipts.every((r) => r.removed)) return "this payment is already saved";
  const id = same ? crypto.randomUUID() : key;
  const [raw] = expensesToRaw(paidExpense(sub));
  const { receipt } = normalizeReceipt(raw, { id: `${id}-1`, today: today(), categories: categories() });
  await addEntry({ id, kind: "question", question: `${sub.service}: paid ${sub.next}`, quiet: true, status: "saving", receipts: [{ data: receipt, result: null, typed: true }] });
  return "saving the payment…";
}

async function onSubs(event) {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const { action, key } = button.dataset;
  if (action === "currency") {
    state.settings = saveSettings({ currency: key });
    return drawSubs();
  }
  const sub = state.data?.subscriptions?.find((s) => s.id === key);
  if (!sub) return;
  if (action === "sub-remove" && !confirm(`Remove ${sub.service} from the list? Its expenses stay.`)) return;
  button.parentElement.querySelectorAll("button").forEach((b) => { b.disabled = true; });
  try {
    if (action === "sub-paid") {
      toast(`${sub.service}: ${await markPaid(sub)}`);
    } else await writeSub({ ...sub, status: { "sub-cancel": "cancelled", "sub-restore": "active", "sub-remove": "removed" }[action] });
  } catch (err) {
    toast(errorText(toAppError(err).code));
    drawSubs();
  }
}

async function onFeed(event) {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const entry = state.entries.find((e) => e.id === button.closest(".entry")?.dataset.id);
  const { action } = button.dataset;
  if (action === "open-settings") open("settings");
  else if (action === "demo-on") changeDemo(true);
  else if (action === "remove") await removeReceipt(entry, button.dataset.receipt);
  else if (action === "category") {
    // One tap is enough: a second one would write to the spreadsheet again.
    button.closest(".choices").querySelectorAll("button").forEach((b) => { b.disabled = true; });
    await chooseCategory(entry, button.dataset.receipt, button.dataset.key);
    draw(entry);
  } else if (action === "period") {
    button.parentElement.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    await choosePeriod(entry, Number(button.dataset.index), button.dataset.key);
  } else if (action === "similar") await chooseSimilar(entry, Number(button.dataset.index), button.dataset.key);
  else if (action === "retry") {
    Object.assign(entry, { status: "queued", error: null });
    await deps.store(entry);
    runQueue();
  }
}

function onStats(event) {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const { action, key } = button.dataset;
  if (action === "month-prev") state.month = shiftMonth(state.month, -1);
  else if (action === "month-next") state.month = shiftMonth(state.month, 1);
  else if (action === "month-open") state.month = key;
  else if (action === "currency") state.settings = saveSettings({ currency: key });
  else if (action === "analyse") {
    $("stats").hidden = true;
    addEntry({ kind: "question", question: `Сделай анализ моих покупок за месяц ${state.month}: на что ушло больше всего, что изменилось по сравнению с прошлым месяцем, что подорожало.` });
    return;
  }
  drawStats();
}

function open(id) {
  if (id === "settings") drawSettings();
  if (id === "stats") {
    state.month = monthOf(today());
    drawStats();
    refresh().catch((err) => toast(errorText(toAppError(err).code)));
  }
  if (id === "subs") {
    drawSubs();
    if (isReady(state.settings)) refresh().catch((err) => toast(errorText(toAppError(err).code)));
  }
  $(id).hidden = false;
}

function changeDemo(on) {
  saveSettings({ demo: on });
  location.reload();
}

async function saveConnection() {
  const patch = {};
  const key = $("key").value.trim();
  const { url, code } = parseConnection($("sheet").value);
  if (key) patch.claudeKey = key;
  if (url) patch.sheetUrl = url;
  if (code) patch.sheetCode = code;
  if ($("sheet").value.trim() && !url && !code) return toast("No web app URL or access code in this text.");
  const leaveDemo = state.settings.demo && Object.keys(patch).length > 0;
  if (leaveDemo) patch.demo = false;
  state.settings = saveSettings(patch);
  // The demo has its own feed and spreadsheet; the real ones are opened and checked at start.
  if (leaveDemo) return location.reload();
  $("key").value = "";
  $("sheet").value = "";
  connect();
  drawSettings();
  drawFeed();
  if (!state.settings.sheetUrl || !state.settings.sheetCode) return toast("Saved.");
  toast("Checking the spreadsheet…");
  try {
    await refresh();
    toast("The spreadsheet is connected.");
    runQueue();
  } catch (err) {
    toast(errorText(toAppError(err).code));
  }
}

function bind() {
  document.querySelectorAll("[data-icon]").forEach((el) => { el.innerHTML = icon(el.dataset.icon); });
  document.querySelectorAll("[data-open]").forEach((el) => el.addEventListener("click", () => open(el.dataset.open)));
  document.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", () => { el.closest(".screen").hidden = true; }));
  $("feed").addEventListener("click", onFeed);
  $("stats-body").addEventListener("click", onStats);
  $("subs-body").addEventListener("click", onSubs);
  $("photo").addEventListener("click", () => $("files").click());
  $("files").addEventListener("change", (e) => { const list = [...e.target.files]; e.target.value = ""; addFiles(list); });
  $("send").addEventListener("click", send);
  $("input").addEventListener("input", grow);
  $("input").addEventListener("keydown", (e) => {
    const touch = matchMedia("(hover: none) and (pointer: coarse)").matches;
    if (e.key !== "Enter" || e.isComposing || e.shiftKey || touch) return;
    e.preventDefault();
    send();
  });
  $("input").addEventListener("paste", (e) => {
    const list = pickFiles(e.clipboardData);
    if (!list.length) return;
    e.preventDefault();
    addFiles(list);
  });
  addEventListener("dragover", (e) => e.preventDefault());
  addEventListener("drop", (e) => { e.preventDefault(); if (isReady(state.settings)) addFiles(pickFiles(e.dataTransfer)); });
  $("pending").addEventListener("click", (e) => {
    const button = e.target.closest("button");
    if (!button) return;
    state.pending.splice(Number(button.dataset.index), 1);
    drawPending();
  });
  $("save").addEventListener("click", saveConnection);
  $("model").addEventListener("change", (e) => { state.settings = saveSettings({ model: e.target.value }); });
  $("limit").addEventListener("change", (e) => { state.settings = saveSettings({ monthlyLimit: Math.max(0, Number(e.target.value) || 0) }); drawSettings(); });
  $("send-now").addEventListener("change", (e) => { state.settings = saveSettings({ sendNow: e.target.checked }); });
  $("demo").addEventListener("change", (e) => changeDemo(e.target.checked));
  addEventListener("online", runQueue);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) runQueue(); });
  setInterval(() => { if (!document.hidden) runQueue(); }, 60_000);
}

async function start() {
  bind();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});
  state.db = await openDb(state.settings.demo ? "receips-demo" : "receips");
  state.entries = await state.db.entries();
  state.data = (await state.db.getCache("data")) ?? null;
  connect();
  drawFeed();
  navigator.storage?.persist?.().catch(() => {});
  if (isReady(state.settings)) {
    refresh().catch((err) => {
      const { code } = toAppError(err);
      if (code !== "network") toast(errorText(code));
    });
    runQueue();
    // The link in the reminder e-mail.
    if (location.hash === "#subscriptions") open("subs");
  }
}

start();
