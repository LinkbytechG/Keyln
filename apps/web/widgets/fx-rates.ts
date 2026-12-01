import { make } from "./dom.js";
import type { WidgetType } from "./registry.js";
import type { DeskState } from "./state.js";
import type { SizeTier } from "../../../packages/contracts/sizing.js";
import { FX_DEFAULT_BASE, FX_DEFAULT_QUOTES, fxName, isFxCode, type FxCode, type FxSnapshot } from "../../../packages/contracts/fx-rates.js";

// T128 (ADR-112), T129 (ADR-113): the exchange-rate readout. T131 (ADR-115): in Use mode a tap opens the daily history of that pair (the intent); library previews and Edit mode stay inert. The Host feeds it central bank reference rates (state.fxRates); the placement only says which currencies.
export const FX_ROWS = { M: 2, L: 6 } as const;
// Four useful digits: 6.6544, 0.8613, 155.34, 1,402; a rate below 1 keeps four significant digits (0.006438).
export function formatRate(rate: number): string {
  const digits = rate < 1 ? Math.min(8, 3 - Math.floor(Math.log10(rate))) : rate < 10 ? 4 : rate < 100 ? 3 : rate < 1000 ? 2 : 0;
  return new Intl.NumberFormat(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(rate);
}
export type FxDirection = "up" | "down" | "flat" | "unknown";
// The change against that currency's previous publication: a direction and the percent with two decimals. A change that rounds to 0.00 is flat.
export function changeOf(rate: number, previous: number | null): { direction: FxDirection; text: string } {
  if (previous === null || !(previous > 0)) return { direction: "unknown", text: "—" };
  const percent = Math.round((rate - previous) / previous * 10000) / 100;
  if (percent === 0) return { direction: "flat", text: "0.00%" };
  const text = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(percent)) + "%";
  return percent > 0 ? { direction: "up", text: `▲ ${text}` } : { direction: "down", text: `▼ ${text}` };
}
export const dataDate = (date: string): string => new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
export function fxAge(at: number, now: number, compact: boolean): string {
  const mins = Math.max(0, Math.floor((now - at) / 60000));
  const span = mins < 1 ? "" : mins < 60 ? `${mins}m` : mins < 1440 ? `${Math.floor(mins / 60)}h` : `${Math.floor(mins / 1440)}d`;
  return !span ? (compact ? "now" : "Updated now") : compact ? `${span} ago` : `Updated ${span} ago`;
}
const SAMPLE: Readonly<Record<string, [number, number]>> = { CNY: [6.6544, 6.6777], HKD: [7.8282, 7.8389], JPY: [155.34, 154.62], EUR: [0.8613, 0.8601] };
function sample(base: FxCode, quotes: readonly FxCode[]): FxSnapshot {
  const now = Date.now();
  const date = new Date(now).toISOString().slice(0, 10), previousDate = new Date(now - 86_400_000).toISOString().slice(0, 10);
  return { base, status: "ready", date, updatedAt: now, checkedAt: now,
    quotes: quotes.map(code => ({ code, rate: SAMPLE[code]?.[0] ?? 1.2345, previous: SAMPLE[code]?.[1] ?? 1.2301, date, previousDate })) };
}
export const fxRatesWidget: WidgetType = {
  type: "fx-rates", forms: ["rates"], interactive: true, minSize: { w: 240, h: 120 }, maxSize: { w: 240, h: 240 },
  create(context) {
    const name = make("span", { className: "fx-name", text: "Exchange rates" });
    const unit = make("span", { className: "fx-unit" });
    const rows = make("div", { className: "fx-rows" });
    const message = make("div", { className: "fx-message" });
    const foot = make("div", { className: "fx-foot" });
    const element = make("div", { className: "w-fx", attrs: { role: "group", "aria-label": "Exchange rates" } }, make("div", { className: "fx-head" }, name, unit), rows, message, foot);
    let state: DeskState | undefined, size: SizeTier = "L", destroyed = false, base: FxCode = FX_DEFAULT_BASE, quotes: FxCode[] = [...FX_DEFAULT_QUOTES], rendered = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const preview = !!context.preview;
    let shownNow: FxCode[] = [];
    // T131 (ADR-115): Edit mode lets the widget be dragged, never opened (the canvas also blocks pointer events inside it).
    const open = (code: FxCode | undefined) => { if (code && !preview && !destroyed && !state?.editing) context.intents.fxHistory(base, code, shownNow); };
    function row(code: FxCode, snapshot: FxSnapshot, names: boolean): HTMLElement {
      const found = snapshot.quotes.find(quote => quote.code === code);
      const label = make("span", { className: "fx-label" }, make("span", { className: "fx-code", text: code }));
      if (names) label.append(make("span", { className: "fx-currency", text: fxName(code) }));
      const change = found ? changeOf(found.rate, found.previous) : { direction: "unknown" as const, text: "—" };
      // The tooltip says which publication the row shows; each currency has its own date.
      const title = `${fxName(code)} per ${fxName(base)}` + (found ? ` · ${dataDate(found.date)}${found.previousDate ? ` (change since ${dataDate(found.previousDate)})` : ""}` : " · no rate");
      const node = make("div", { className: "fx-row", attrs: { "data-code": code, title } }, label,
        make("span", { className: "fx-rate", text: found ? formatRate(found.rate) : "—" }),
        make("span", { className: "fx-change", text: change.text, attrs: { "data-dir": change.direction } }));
      if (!preview) {
        node.setAttribute("role", "button"); node.setAttribute("tabindex", "0"); node.setAttribute("aria-label", `${fxName(base)} to ${fxName(code)}, daily history`);
        node.addEventListener("click", event => { event.stopPropagation(); open(code); });
        node.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); open(code); } });
      }
      return node;
    }
    function draw() {
      if (destroyed) return;
      const now = Date.now(), compact = size === "M", shown = quotes.slice(0, FX_ROWS[compact ? "M" : "L"]);
      const snapshot = preview ? sample(base, shown) : state?.fxRates?.[base], online = preview || !!state?.connection.online;
      const status = snapshot?.status ?? "loading", measured = !!snapshot && snapshot.quotes.length > 0 && snapshot.date !== null && (status === "ready" || status === "stale" || status === "loading");
      const key = JSON.stringify([snapshot, base, shown, compact, online, Math.floor(now / 60000)]);
      if (key === rendered) return; rendered = key;
      element.dataset.compact = String(compact); shownNow = shown;
      unit.textContent = `1 ${base}`; unit.title = fxName(base);
      rows.hidden = !measured; message.hidden = measured;
      const old = !!measured && (!online || status === "stale");
      element.dataset.stale = String(old);
      if (measured && snapshot) {
        // A line with a name under the code fits only when the widget shows a few rows.
        rows.replaceChildren(...shown.map(code => row(code, snapshot, !compact && shown.length <= 3)));
        const date = dataDate(snapshot.date!), age = snapshot.updatedAt ? fxAge(snapshot.updatedAt, now, true) : ""; // Short at every size: "Central banks · 30 Nov" plus a long "Updated …" did not fit L in a CJK locale (the tooltip has the full time).
        foot.dataset.warning = String(old);
        foot.textContent = preview ? "Sample data" : !online ? `Mac disconnected · ${date}` : status === "stale" ? `Stale · Central banks · ${date}` : `Central banks · ${date}${age ? ` · ${age}` : ""}`;
        foot.title = snapshot.updatedAt ? `Central bank reference rates, newest from ${date}. Fetched ${new Date(snapshot.updatedAt).toLocaleString()}.` : "";
      } else {
        rows.replaceChildren(); foot.dataset.warning = "false"; foot.title = "";
        const copy = !online ? ["Mac disconnected", "Reconnect to see rates."] : status === "unavailable" ? ["Rates unavailable", "Your Mac could not reach the rate service."] : ["Loading rates…", "Your Mac is fetching them."];
        message.replaceChildren(make("p", { className: "fx-state-title", text: copy[0] }), make("p", { className: "fx-state-detail", text: copy[1] }));
        foot.textContent = compact ? "" : "Central bank reference rates";
      }
    }
    function schedule() {
      clearTimeout(timer); timer = undefined;
      if (destroyed || preview || document.hidden) return;
      timer = setTimeout(() => { draw(); schedule(); }, 60000 - Date.now() % 60000);
    }
    const visible = () => { draw(); schedule(); };
    document.addEventListener?.("visibilitychange", visible);
    // A tap anywhere else on the widget (head, footer, a message) opens the first currency; a row stops its own click first.
    if (!preview) { element.dataset.interactive = "true"; element.addEventListener("click", () => open(shownNow[0])); }
    draw(); schedule();
    return { element, update(next) { state = next; draw(); }, preset(next) { if (size !== next) { size = next; draw(); } },
      currencies(nextBase, nextQuotes) {
        if (!isFxCode(nextBase) || !nextQuotes.every(isFxCode)) return;
        if (base !== nextBase || quotes.join() !== nextQuotes.join()) { base = nextBase; quotes = [...nextQuotes] as FxCode[]; draw(); }
      },
      destroy() { destroyed = true; clearTimeout(timer); document.removeEventListener?.("visibilitychange", visible); element.remove(); } };
  },
};
