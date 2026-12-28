// Demo mode: a made-up receipt and spreadsheet, so the app can be tried without a key and without money.
import { shiftMonth, monthOf } from "./stats.js";
import { DEFAULT_CATEGORIES } from "./prompt.js";

const RATE = 5.35;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const LINES = [
  ["LAPTE ZUZU 3,5% 1L", "Молоко", 2, 7.49, "Еда", "Молочное и яйца"],
  ["PIEPT PUI KG", "Куриное филе", 0.8, 29.99, "Еда", "Мясо и рыба"],
  ["PAINE ALBA 500G", "Хлеб", 1, 5.49, "Еда", "Хлеб и выпечка"],
  ["BERE URSUS 0,5L", "Пиво светлое", 4, 4.99, "Алкоголь", ""],
  ["APA BORSEC 2L", "Вода минеральная", 2, 4.29, "Напитки", ""],
  ["DETERGENT ARIEL", "Средство для стирки", 1, 42.99, "Бытовая химия", ""],
  ["GARANTIE SGR", "Залог за тару", 6, 0.5, "Залог за тару (SGR)", ""],
];
const cents = (n) => Math.round(n * 100) / 100;

export function createDemoSheet(today) {
  const data = { ok: true, categories: DEFAULT_CATEGORIES, receipts: [], items: [] };
  const add = (receipt) => {
    const row = { id: receipt.id, date: receipt.date, time: receipt.time, store: receipt.store, items: receipt.items.length,
      total: receipt.total, currency: "RON", rate: RATE, ron: receipt.total, eur: cents(receipt.total / RATE), check: receipt.check };
    data.receipts.push(row);
    data.items.push(...receipt.items.map((i) => ({ ...i, date: receipt.date, store: receipt.store, currency: "RON", ron: i.amount, eur: cents(i.amount / RATE), receiptId: receipt.id })));
    return row;
  };
  ["Kaufland", "Mega Image", "Lidl"].forEach((store, n) => {
    const items = LINES.slice(n, n + 5).map(([ro, ru, qty, price, category, subcategory]) => ({
      ro, ru, qty, unit: "pcs", category, subcategory, amount: cents(qty * price * (0.9 + n * 0.03)),
    }));
    add({ id: `demo-${n}`, store, date: `${shiftMonth(monthOf(today), n - 3)}-05`, time: "12:00", items, total: cents(items.reduce((s, i) => s + i.amount, 0)), check: "" });
  });
  return {
    load: async () => structuredClone(data),
    save: async (receipt) => {
      await pause(300);
      const same = data.receipts.find((r) => r.date === receipt.date && r.total === receipt.total && r.id !== receipt.id);
      return same ? { ok: true, status: "duplicate", receipt: same } : { ok: true, status: "saved", receipt: add(receipt) };
    },
    remove: async (id) => {
      data.receipts = data.receipts.filter((r) => r.id !== id);
      data.items = data.items.filter((r) => r.receiptId !== id);
      return { ok: true };
    },
  };
}

export function createDemoClient(today) {
  let n = 0;
  const reply = (text) => ({ content: [{ type: "text", text }], stop_reason: "end_turn", usage: {}, model: "demo" });
  return { beta: { messages: { create: async (params) => {
    await pause(700);
    if (params.output_config.format) {
      n += 1;
      const items = LINES.map(([ro, ru, quantity, unit_price, category, subcategory]) => ({
        name_original: ro, name_ru: ru, quantity, unit: ro.endsWith("KG") ? "kg" : "pcs", unit_price, discount: 0,
        amount: cents(quantity * unit_price + (ro.startsWith("PAINE") ? n - 1 : 0)), category, subcategory,
      }));
      return reply(JSON.stringify({ receipts: [{ store: "Lidl", address: "", date: today, time: "18:20", receipt_no: "", currency: "RON", items, receipt_discount: 0, total: cents(items.reduce((s, i) => s + i.amount, 0)) }], problem: "" }));
    }
    return reply(params.tools ? "Это демо: настоящий ответ Claude появится после подключения ключа." : "Демо: здесь будет короткий вывод Claude о тратах этого месяца.");
  } } } };
}
