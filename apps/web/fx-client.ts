import { parseFxReply, type FxCode, type FxSnapshot, type FxWant } from "../../packages/contracts/fx-rates.js";

// T128 (ADR-112): the page asks its own Host for the cached exchange rates; it never contacts the rate service. Separate from action and
// configuration transport, like the subscription client: a failed lookup never disconnects the console or saves a draft.
export type FxRows = Partial<Record<FxCode, FxSnapshot>>;
export const FX_POLL_MS = 60_000, FX_WAIT_MS = 5_000;
export function createFxClient(changed: (rows: FxRows) => void, transport: typeof fetch = fetch) {
  let bases: FxCode[] = [], wants: FxWant[] = [], online = false, key = "", epoch = 0, stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined, controller: AbortController | undefined;
  let rows: FxRows = {};
  function cancel() { epoch++; clearTimeout(timer); timer = undefined; controller?.abort(); controller = undefined; }
  // Rates are published once an hour. While some base or currency has nothing yet (a widget just saved, the Host still fetching) the page asks again soon.
  const waiting = () => wants.some(({ base, quotes }) => { const row = rows[base]; return !row || row.status === "loading" || (row.status === "ready" && quotes.some(code => !row.quotes.some(quote => quote.code === code))); });
  async function poll() {
    if (stopped || !online || !bases.length || document.hidden || controller) return;
    const ticket = epoch, wanted = [...bases], abort = new AbortController(); controller = abort;
    const timeout = setTimeout(() => abort.abort(), 5000);
    try {
      const response = await transport("/api/fx-rates", { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json", "X-Keyln-Client": "1" }, body: "{}", signal: abort.signal });
      if (stopped || ticket !== epoch || abort.signal.aborted || !online) return;
      if (response.status === 401) { rows = {}; online = false; changed(rows); return; }
      if (!response.ok) throw new Error("Rates unavailable.");
      const parsed = parseFxReply(await response.json());
      if (stopped || ticket !== epoch || abort.signal.aborted || !online) return;
      // Only the bases this page shows are kept; a base the Host has not heard of yet simply has no row (the widget says it is loading).
      rows = Object.fromEntries(parsed.filter(row => wanted.includes(row.base)).map(row => [row.base, row])); changed(rows);
    } catch {
      if (!stopped && ticket === epoch && online) {
        const next: FxRows = {};
        for (const base of wanted) { const previous = rows[base]; next[base] = previous?.quotes.length ? { ...previous, status: "stale" } : { base, status: "unavailable", date: null, previousDate: null, quotes: [], updatedAt: null, checkedAt: null }; }
        rows = next; changed(rows);
      }
    } finally {
      clearTimeout(timeout);
      if (controller === abort) controller = undefined;
      if (!stopped && ticket === epoch && online && !document.hidden) timer = setTimeout(() => { timer = undefined; void poll(); }, waiting() ? FX_WAIT_MS : FX_POLL_MS);
    }
  }
  const visible = () => { cancel(); if (!document.hidden) void poll(); };
  document.addEventListener("visibilitychange", visible);
  return {
    // What the placed widgets ask for (fxWantsOf). A new base or a new currency asks the Host at once.
    sync(next: readonly FxWant[], connected: boolean) {
      const distinct = [...new Set(next.map(want => want.base))].sort(), signature = `${connected}/${next.map(want => `${want.base}:${want.quotes.join(",")}`).sort().join(";")}`;
      if (signature === key) return;
      key = signature; cancel(); online = connected; bases = distinct; wants = next.map(want => ({ base: want.base, quotes: [...want.quotes] }));
      // Removed widgets release their data. Authentication loss removes all values; ordinary offline rendering keeps them marked disconnected.
      rows = Object.fromEntries(Object.entries(rows).filter(([base]) => bases.includes(base as FxCode)));
      changed(rows);
      if (online) void poll();
    },
    stop() { stopped = true; cancel(); document.removeEventListener("visibilitychange", visible); },
  };
}
