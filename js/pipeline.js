// The way of a receipt from the photo to the spreadsheet. Every step is stored on the phone, so work that is
// already paid for is not repeated when the connection drops or the phone closes the app.
import { normalizeReceipt, betterReading } from "./receipt.js";
import { toAppError, isTemporary } from "./claude.js";

// deps: prepare(files, {detail}), read(parts, {recheck, note}), save(receipt), comment(ids), store(entry),
//       today(), categories()
export async function processReceipts(entry, deps) {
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
    for (const item of entry.receipts) {
      if (item.result) continue;
      const answer = await deps.save(item.data);
      item.result = { status: answer.status, ...answer.receipt };
      await deps.store(entry);
    }
    await update({ status: "done", files: [] });
  } catch (err) {
    const error = toAppError(err);
    await update({ status: isTemporary(error) ? "waiting" : "failed", error: error.code });
    return entry;
  }

  const newIds = entry.receipts.filter((r) => r.result.status === "saved").map((r) => r.result.id);
  if (newIds.length) {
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
