import { make } from "./dom.js";
import type { WidgetType } from "./registry.js";
import type { DeskState } from "./state.js";
import type { SizeTier } from "../../../packages/contracts/sizing.js";
import { FX_DEFAULT_BASE, FX_DEFAULT_PAIRS, FX_DEFAULT_QUOTES, fxName, isFxCode, type FxCode, type FxPair, type FxSnapshot } from "../../../packages/contracts/fx-rates.js";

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
// T132: the pairs preview also shows a pair whose base is not the US dollar.
const SAMPLE_FROM: Readonly<Record<string, [number, number]>> = { "EUR/USD": [1.1610, 1.1626] };
function sample(base: FxCode, quotes: readonly FxCode[]): FxSnapshot {
  const now = Date.now();
  const date = new Date(now).toISOString().slice(0, 10), previousDate = new Date(now - 86_400_000).toISOString().slice(0, 10);
  return { base, status: "ready", date, updatedAt: now, checkedAt: now,
    quotes: quotes.map(code => { const [rate, previous] = SAMPLE_FROM[`${base}/${code}`] ?? (base === "USD" ? SAMPLE[code] : undefined) ?? [1.2345, 1.2301]; return { code, rate, previous, date, previousDate }; }) };
}
// T132 (ADR-116): the "pairs" form reads each row as a sentence, "1 USD = 6.6504 CNY", and every row may have its own base. The M and L counts at the design
// size; T134 counts by the drawn height (fxRowCapacity).
export const FX_PAIR_ROWS = { M: 2, L: 8 } as const;
// T133 (ADR-117): compact spacing has fixed 22px rows that do not stretch, so a Compact (M) widget has room for a third row.
export const FX_PAIR_ROWS_COMPACT = { M: 3, L: 8 } as const;
interface Line { base: FxCode; quote: FxCode }
// T134 (ADR-118): how many rows fit, from the widget's drawn height in px (title, footer and padding, then a minimum per row). Rates rows need about 24px (a
// name line appears only with three rows or fewer), Pairs rows 18px, compact Pairs rows exactly 22px. Rates at M always shows two, as before; Pairs always keeps two
// (a short phone M hides the footer to make room). Before the widget is measured, the design height in u stands in for px, which gives the old M/L counts.
export function fxRowCapacity(form: "rates" | "pairs", compactSpacing: boolean, tier: SizeTier, heightPx: number): number {
  if (form === "rates") return tier === "M" ? FX_ROWS.M : Math.max(2, Math.floor((heightPx - 82) / 24));
  return Math.max(2, Math.floor(compactSpacing ? (heightPx - 46) / 22 : (heightPx - 80) / 18));
}
const usable = (snapshot: FxSnapshot | undefined): snapshot is FxSnapshot =>
  !!snapshot && snapshot.quotes.length > 0 && snapshot.date !== null && (snapshot.status === "ready" || snapshot.status === "stale" || snapshot.status === "loading");
export const fxRatesWidget: WidgetType = {
  type: "fx-rates", forms: ["rates", "pairs"], interactive: true, minSize: { w: 240, h: 120 }, maxSize: { w: 240, h: 240 },
  create(context) {
    const pairsForm = context.form === "pairs";
    const name = make("span", { className: "fx-name", text: "Exchange rates" });
    const unit = make("span", { className: "fx-unit" });
    const rows = make("div", { className: "fx-rows" });
    const message = make("div", { className: "fx-message" });
    const foot = make("div", { className: "fx-foot" });
    const element = make("div", { className: "w-fx", attrs: { role: "group", "aria-label": "Exchange rates", "data-form": pairsForm ? "pairs" : "rates" } }, make("div", { className: "fx-head" }, name, ...(pairsForm ? [] : [unit])), rows, message, foot);
    let state: DeskState | undefined, size: SizeTier = "L", destroyed = false, base: FxCode = FX_DEFAULT_BASE, quotes: FxCode[] = [...FX_DEFAULT_QUOTES], rendered = "";
    let pairs: FxPair[] = FX_DEFAULT_PAIRS.map(pair => ({ ...pair })), tight = false, fixedLines = 0, drawnPx = 0;
    // T134: the drawn height decides the row count; a change of height (a taller widget, a phone layout) redraws.
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => { const h = element.clientHeight; if (h > 0 && Math.abs(h - drawnPx) >= 1) { drawnPx = h; draw(); } }) : undefined;
    observer?.observe(element);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const preview = !!context.preview;
    let shownNow: Line[] = [];
    // T131 (ADR-115): Edit mode lets the widget be dragged, never opened (the canvas also blocks pointer events inside it). The dialog's switcher lists the shown quotes of the same base.
    const open = (line: Line | undefined) => {
      if (!line || preview || destroyed || state?.editing) return;
      context.intents.fxHistory(line.base, line.quote, shownNow.filter(other => other.base === line.base).map(other => other.quote));
    };
    function row(line: Line, snapshot: FxSnapshot | undefined, names: boolean): HTMLElement {
      const { base: from, quote: code } = line;
      const found = snapshot?.quotes.find(quote => quote.code === code);
      const change = found ? changeOf(found.rate, found.previous) : { direction: "unknown" as const, text: "—" };
      const rate = make("span", { className: "fx-rate", text: found ? formatRate(found.rate) : "—" });
      // A sentence row has less room for the number: a very small rate (0.00005912) is drawn a little smaller instead of running into the quote code.
      if (pairsForm && found && formatRate(found.rate).length > 8) rate.dataset.long = "true";
      const delta = make("span", { className: "fx-change", text: change.text, attrs: { "data-dir": change.direction } });
      // The tooltip says which publication the row shows; each currency has its own date.
      const title = `${fxName(code)} per ${fxName(from)}` + (found ? ` · ${dataDate(found.date)}${found.previousDate ? ` (change since ${dataDate(found.previousDate)})` : ""}` : " · no rate");
      let node: HTMLElement;
      if (pairsForm) {
        node = make("div", { className: "fx-row fx-pair", attrs: { "data-base": from, "data-code": code, title } },
          make("span", { className: "fx-one", text: "1" }), make("span", { className: "fx-code", text: from }), make("span", { className: "fx-equals", text: "=" }),
          rate, make("span", { className: "fx-code fx-quote", text: code }), delta);
      } else {
        const label = make("span", { className: "fx-label" }, make("span", { className: "fx-code", text: code }));
        if (names) label.append(make("span", { className: "fx-currency", text: fxName(code) }));
        node = make("div", { className: "fx-row", attrs: { "data-code": code, title } }, label, rate, delta);
      }
      if (!preview) {
        node.setAttribute("role", "button"); node.setAttribute("tabindex", "0"); node.setAttribute("aria-label", `${fxName(from)} to ${fxName(code)}, daily history`);
        node.addEventListener("click", event => { event.stopPropagation(); open(line); });
        node.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); open(line); } });
      }
      return node;
    }
    function draw() {
      if (destroyed) return;
      const now = Date.now(), compact = size === "M";
      // T134: a widget sized by rate rows (`lines`) is built to hold exactly that many; a preset counts what fits its drawn height.
      const capacity = fixedLines || fxRowCapacity(pairsForm ? "pairs" : "rates", tight, size, drawnPx || (compact ? 120 : 240));
      const shown: Line[] = pairsForm ? pairs.slice(0, capacity) : quotes.slice(0, capacity).map(quote => ({ base, quote }));
      const bases = [...new Set(shown.map(line => line.base))];
      const snapshots = new Map(bases.map(from => [from, preview ? sample(from, shown.filter(line => line.base === from).map(line => line.quote)) : state?.fxRates?.[from]] as const));
      const online = preview || !!state?.connection.online;
      const good = [...snapshots.values()].filter(usable), measured = good.length > 0;
      const unavailable = bases.length > 0 && bases.every(from => snapshots.get(from)?.status === "unavailable");
      const key = JSON.stringify([[...snapshots], shown, compact, tight, fixedLines, online, Math.floor(now / 60000)]);
      if (key === rendered) return; rendered = key;
      element.dataset.compact = String(compact); shownNow = shown;
      if (pairsForm) { element.dataset.few = String(shown.length <= 4); element.dataset.spacing = tight ? "compact" : "normal"; }
      element.dataset.lines = String(fixedLines > 0);
      if (!pairsForm) { unit.textContent = `1 ${base}`; unit.title = fxName(base); }
      rows.hidden = !measured; message.hidden = measured;
      const old = measured && (!online || good.some(snapshot => snapshot.status === "stale"));
      element.dataset.stale = String(old);
      if (measured) {
        // A line with a name under the code fits only when the widget shows a few rows.
        rows.replaceChildren(...shown.map(line => row(line, snapshots.get(line.base), !compact && shown.length <= 3)));
        const newest = good.reduce((latest, snapshot) => snapshot.date! > latest ? snapshot.date! : latest, ""), date = dataDate(newest);
        // Several bases: the age is the oldest fetch among them, so "now" never hides a base that has not refreshed.
        const fetched = good.map(snapshot => snapshot.updatedAt).filter((at): at is number => at !== null), oldest = fetched.length ? Math.min(...fetched) : null;
        const age = oldest ? fxAge(oldest, now, true) : ""; // Short at every size: "Central banks · 30 Nov" plus a long "Updated …" did not fit L in a CJK locale (the tooltip has the full time).
        const stale = good.some(snapshot => snapshot.status === "stale");
        foot.dataset.warning = String(old);
        foot.textContent = preview ? "Sample data" : !online ? `Mac disconnected · ${date}` : stale ? `Stale · Central banks · ${date}` : `Central banks · ${date}${age ? ` · ${age}` : ""}`;
        foot.title = oldest ? `Central bank reference rates, newest from ${date}. Fetched ${new Date(oldest).toLocaleString()}.` : "";
      } else {
        rows.replaceChildren(); foot.dataset.warning = "false"; foot.title = "";
        const copy = !online ? ["Mac disconnected", "Reconnect to see rates."] : unavailable ? ["Rates unavailable", "Your Mac could not reach the rate service."] : ["Loading rates…", "Your Mac is fetching them."];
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
    // A tap anywhere else on the widget (head, footer, a message) opens the first row; a row stops its own click first.
    if (!preview) { element.dataset.interactive = "true"; element.addEventListener("click", () => open(shownNow[0])); }
    draw(); schedule();
    return { element, update(next) { state = next; draw(); }, preset(next) { if (size !== next) { size = next; draw(); } },
      currencies(nextBase, nextQuotes) {
        if (pairsForm || !isFxCode(nextBase) || !nextQuotes.every(isFxCode)) return;
        if (base !== nextBase || quotes.join() !== nextQuotes.join()) { base = nextBase; quotes = [...nextQuotes] as FxCode[]; draw(); }
      },
      pairs(next) {
        if (!pairsForm || !next.every(pair => isFxCode(pair.base) && isFxCode(pair.quote))) return;
        const text = (list: readonly { base: string; quote: string }[]) => list.map(pair => `${pair.base}/${pair.quote}`).join();
        if (text(pairs) !== text(next)) { pairs = next.map(pair => ({ base: pair.base as FxCode, quote: pair.quote as FxCode })); draw(); }
      },
      spacing(next) { if (pairsForm && tight !== next) { tight = next; draw(); } },
      lines(next) { const value = next ?? 0; if (fixedLines !== value) { fixedLines = value; draw(); } },
      destroy() { destroyed = true; observer?.disconnect(); clearTimeout(timer); document.removeEventListener?.("visibilitychange", visible); element.remove(); } };
  },
};
