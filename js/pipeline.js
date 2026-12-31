// The way of a receipt from the photo to the spreadsheet. Every step is stored on the phone, so work that is
// already paid for is not repeated when the connection drops or the phone closes the app.
import { normalizeReceipt, betterReading } from "./receipt.js";
import { settlePeriods } from "./subs.js";
import { toAppError, isTemporary } from "./claude.js";

// deps: prepare(files, {detail}), read(parts, {recheck, note}), similar(receipt), save(receipt, options), comment(ids),
//       subscribe(data), store(entry), today(), categories()
// entry.receipts: { data, result, typed, similar, choice }. A receipt that looks like a purchase already added without
// a receipt gets "similar" and is not saved until the person makes a choice: "replace" or "both".
// data.sub is there for a subscription. Its charge updates the list of subscriptions; an announced charge goes only to the
// list. "listed" says that is done; "before" is the line as it was, to undo it. entry.quiet: no comment from Claude.
export const needsChoice = (item) => !item.result && Boolean(item.similar?.length) && !item.choice;

export const needsPeriod = (item) => Boolean(item.result && item.data.sub && !item.listed && !item.removed) && item.result.status !== "duplicate";

// The list of subscriptions after a saved charge. Without a known period it waits for the person's answer.
export async function listSubscription(item, deps) {
  const answer = await deps.subscribe(item.data);
  if (answer.unclear) return;
  item.data.sub.period = answer.period;
  item.before = answer.before;
  item.listed = true;
  if (answer.sub) {
    item.subId = answer.sub.id;
    if (item.data.sub.announced) Object.assign(item.result, { ron: answer.sub.ron, eur: answer.sub.eur });
  }
}

function saveOptions({ typed, similar, choice }) {
  if (typed) return { force: true };
  if (!choice) return {};
  const ignore = similar.map((s) => s.id);
  return choice === "replace" ? { ignore, replaces: ignore[0] } : { ignore };
}

export async function processReceipts(entry, deps) {
  let saved = false;
  const update = async (patch) => {
    Object.assign(entry, patch);
    await deps.store(entry);
  };

  try {
    if (!entry.receipts) {
      await update({ status: "reading", error: null });
      const found = await readAll(entry, deps);
      if (!found.receipts.length) {
        await update({ status: "unreadable", problem: found.problem, files: [] });
        return entry;
      }
      await update({ receipts: found.receipts.map((r) => ({ data: r.receipt, result: null })) });
    }
    await update({ status: "saving", error: null });
    settlePeriods(entry.receipts);
    for (const item of entry.receipts) {
      if (!item.result && item.data.sub?.announced) item.result = { status: "listed", id: item.data.id };
      if (!item.result) {
        if (!item.typed && !item.choice) item.similar = await deps.similar(item.data);
        if (needsChoice(item)) {
          await deps.store(entry);
          continue;
        }
        const answer = await deps.save(item.data, saveOptions(item));
        item.result = { status: answer.status, ...answer.receipt };
        saved = true;
        await deps.store(entry);
      }
      if (needsPeriod(item)) {
        await listSubscription(item, deps);
        await deps.store(entry);
      }
    }
    await update({ status: "done", files: [] });
  } catch (err) {
    const error = toAppError(err);
    await update({ status: isTemporary(error) ? "waiting" : "failed", error: error.code });
    return entry;
  }

  const newIds = entry.receipts.filter((r) => r.result?.status === "saved" && !r.removed).map((r) => r.result.id);
  if (!entry.quiet && newIds.length && (saved || !entry.comment)) {
    try {
      await update({ comment: await deps.comment(newIds) });
    } catch {
      // The receipt is saved; a missing comment is not a failure.
    }
  }
  return entry;
}

async function readAll(entry, deps) {
  const normalize = (raw) => (raw.receipts ?? [])
    .map((r, i) => normalizeReceipt(r, { id: `${entry.id}-${i + 1}`, today: deps.today(), categories: deps.categories() }))
    .filter((r) => r.receipt.items.length);

  const raw = await deps.read(await deps.prepare(entry.files, { detail: false }), { recheck: false, note: entry.note });
  let receipts = normalize(raw);
  if (receipts.some((r) => r.mismatch)) {
    try {
      const again = await deps.read(await deps.prepare(entry.files, { detail: true }), { recheck: true, note: entry.note });
      receipts = betterReading(receipts, normalize(again));
    } catch {
      // The first reading stays and is saved with a note.
    }
  }
  return { receipts, problem: raw.problem };
}
