// Talks to the Apps Script web app inside the spreadsheet.
import { AppError } from "./claude.js";

// The person pastes the web app URL and the access code together, in any order.
export function parseConnection(text) {
  const url = text.match(/https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec/)?.[0] ?? "";
  const code = text.replace(url, " ").match(/\b[0-9a-f]{32}\b/)?.[0] ?? "";
  return { url, code };
}

export function createSheet({ url, code, fetch: send = globalThis.fetch.bind(globalThis) }) {
  async function call(action, payload = {}) {
    if (!url || !code) throw new AppError("no_sheet");
    let answer;
    try {
      // text/plain keeps this a simple request: Apps Script does not answer CORS preflight.
      const response = await send(url, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ code, action, ...payload }),
      });
      answer = await response.text();
    } catch {
      throw new AppError("network");
    }
    let data;
    try {
      data = JSON.parse(answer);
    } catch {
      // Google shows an HTML page when the script is not deployed for everyone or is out of quota.
      throw new AppError("sheet_page");
    }
    if (!data.ok) throw new AppError(data.error ?? "script_error", data.message);
    return data;
  }
  return {
    load: () => call("data"),
    // options: force saves even if the same purchase exists; ignore lists ids that do not count as the same purchase;
    // replaces is the id of a purchase to delete once the receipt is saved.
    save: (receipt, options = {}) => call("save", { receipt, ...options }),
    setCategory: (id, category) => call("category", { id, category }),
    remove: (id) => call("delete", { id }),
    // Writes one line of the Subscriptions sheet; status "removed" deletes it.
    saveSubscription: (subscription) => call("subscription", { subscription }),
  };
}
