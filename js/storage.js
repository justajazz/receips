// IndexedDB: the chat feed (with files that still wait to be read) and a copy of the spreadsheet for offline use.
const req = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });

export async function openDb(name) {
  const open = indexedDB.open(name, 1);
  open.onupgradeneeded = () => {
    open.result.createObjectStore("entries", { keyPath: "id" });
    open.result.createObjectStore("cache");
  };
  const db = await req(open);
  const run = (store, mode, work) => new Promise((ok, no) => {
    const tx = db.transaction(store, mode);
    const r = work(tx.objectStore(store));
    tx.oncomplete = () => ok(r?.result);
    tx.onerror = tx.onabort = () => no(tx.error);
  });
  return {
    entries: async () => (await run("entries", "readonly", (s) => s.getAll())).sort((a, b) => a.createdAt - b.createdAt),
    putEntry: (entry) => run("entries", "readwrite", (s) => s.put(entry)),
    deleteEntry: (id) => run("entries", "readwrite", (s) => s.delete(id)),
    getCache: (key) => run("cache", "readonly", (s) => s.get(key)),
    putCache: (key, value) => run("cache", "readwrite", (s) => s.put(value, key)),
  };
}
