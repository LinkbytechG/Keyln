import { FX_HISTORY_DEFAULT_RANGE, FX_HISTORY_RANGES, fxName, parseFxHistory, type FxCode, type FxHistory, type FxRange, type FxWant } from "../../packages/contracts/fx-rates.js";
import { make } from "./widgets/dom.js";
import { changeOf, dataDate, formatRate } from "./widgets/fx-rates.js";

// T131 (ADR-115): the daily history of one exchange-rate pair, opened by a tap on the widget in Use mode. The page asks its own Host (which asks the rate service); it draws
// the chart itself as inline SVG made with DOM calls (no markup strings, no library). Separate from action and configuration transport, like the rates client.
// The wait is longer than the Host's own 15 s limit on the rate service, so a slow answer is not dropped just before it arrives.
export const FX_HISTORY_KEEP_MS = 600_000, FX_HISTORY_WAIT_MS = 20_000;
const SVG = "http://www.w3.org/2000/svg";
export interface FxGeometry { width: number; height: number; left: number; right: number; top: number; bottom: number; xs: number[]; ys: number[]; ticks: { value: number; y: number; text: string }[]; line: string; area: string }
const decimalsOf = (step: number) => { const text = step.toFixed(10).replace(/0+$/, ""), at = text.indexOf("."); return at < 0 ? 0 : text.length - at - 1; };
/** Rounded gridline values (1, 2, 2.5, 5 times a power of ten) inside [low, high]; usually three to five of them. */
export function niceTicks(low: number, high: number, target = 4): number[] {
  const span = high - low; if (!(span > 0)) return [low];
  const raw = span / target, power = 10 ** Math.floor(Math.log10(raw)), unit = raw / power;
  const near = (limit: number) => unit <= limit * (1 + 1e-9), step = (near(1) ? 1 : near(2) ? 2 : near(2.5) ? 2.5 : near(5) ? 5 : 10) * power, digits = decimalsOf(step), out: number[] = [];
  for (let value = Math.ceil(low / step - 1e-9) * step; value <= high + step * 1e-9; value += step) out.push(Number(value.toFixed(digits)));
  return out;
}
/** Where everything sits in a width x height box. Time runs along x in proportion to the dates (a weekend is a gap); the rate range gets 8% of room above and below. */
export function geometry(points: readonly { date: string; rate: number }[], width: number, height: number): FxGeometry {
  const rates = points.map(point => point.rate); let low = Math.min(...rates), high = Math.max(...rates);
  const room = (high - low) * 0.08 || Math.abs(high) * 0.01 || 1; low -= room; high += room;
  // Three to five gridlines: ask for finer steps until at least three fall inside the range.
  let values = niceTicks(low, high, 4);
  for (let target = 5; values.length < 3 && target <= 12; target++) values = niceTicks(low, high, target);
  const digits = decimalsOf(values.length > 1 ? values[1]! - values[0]! : 1);
  const format = new Intl.NumberFormat(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const labels = values.map(value => format.format(value)), gutter = Math.ceil(Math.max(...labels.map(label => label.length)) * 6.6 + 12);
  const top = 10, bottom = height - 24, left = 2, right = Math.max(left + 40, width - gutter);
  const times = points.map(point => Date.parse(`${point.date}T00:00:00Z`)), t0 = times[0]!, span = times.at(-1)! - t0 || 1;
  const xs = times.map(time => left + (time - t0) / span * (right - left)), ys = rates.map(rate => bottom - (rate - low) / (high - low) * (bottom - top));
  const round = (value: number) => Math.round(value * 100) / 100;
  const line = xs.map((x, i) => `${i ? "L" : "M"}${round(x)} ${round(ys[i]!)}`).join(" ");
  return { width, height, left, right, top, bottom, xs, ys, line, area: `${line} L${round(xs.at(-1)!)} ${bottom} L${round(xs[0]!)} ${bottom} Z`,
    ticks: values.map((value, i) => ({ value, text: labels[i]!, y: round(bottom - (value - low) / (high - low) * (bottom - top)) })) };
}
const dayText = (date: string, year: boolean) => year ? new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`)) : dataDate(date);
const node = (tag: string, attrs: Record<string, string | number> = {}): SVGElement => {
  const item = document.createElementNS(SVG, tag) as SVGElement;
  for (const [name, value] of Object.entries(attrs)) item.setAttribute(name, String(value));
  return item;
};
export interface FxHistoryOptions { online: () => boolean; transport?: typeof fetch; now?: () => number }
export function createFxHistory(options: FxHistoryOptions) {
  const transport = options.transport ?? ((input, init) => fetch(input, init)), now = options.now ?? Date.now;
  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const dialog = el<HTMLDialogElement>("fx-history"), title = el("fx-history-title"), names = el("fx-history-names"), chips = el("fx-history-quotes"), ranges = el("fx-history-ranges");
  const summary = el("fx-history-summary"), chart = el("fx-history-chart"), message = el("fx-history-message"), retry = el<HTMLButtonElement>("fx-history-retry"), status = el("fx-history-state");
  const cache = new Map<string, { history: FxHistory; at: number }>();
  let base: FxCode | undefined, quote: FxCode | undefined, quotes: FxCode[] = [], range: FxRange = FX_HISTORY_DEFAULT_RANGE;
  let ticket = 0, controller: AbortController | undefined, shown: FxHistory | undefined, geom: FxGeometry | undefined, cursor: number | undefined, scrubbing = false;
  let guide: SVGElement | undefined, dot: SVGElement | undefined, nowRate: HTMLElement, nowDate: HTMLElement;
  const rangeButtons = new Map<FxRange, HTMLButtonElement>();
  for (const value of FX_HISTORY_RANGES) {
    const button = make("button", { className: "fx-hist-seg", text: value, attrs: { type: "button", "aria-pressed": String(value === range) } });
    button.addEventListener("click", () => { if (range !== value) { range = value; mark(); void load(); } });
    rangeButtons.set(value, button);
  }
  ranges.replaceChildren(...rangeButtons.values());
  function mark() {
    for (const [value, button] of rangeButtons) button.setAttribute("aria-pressed", String(value === range));
    for (const button of chips.children as unknown as HTMLElement[]) button.setAttribute("aria-pressed", String(button.textContent === quote));
  }
  function stop() { ticket++; clearTimeout(timer); controller?.abort(); controller = undefined; }
  let timer: ReturnType<typeof setTimeout> | undefined;
  function say(text: string | null, retryable = false) {
    // One state at a time: a message and no chart, or the chart.
    status.hidden = text === null; retry.hidden = !retryable; message.textContent = text ?? "";
    chart.hidden = text !== null; summary.hidden = text !== null; shown = text === null ? shown : undefined; cursor = undefined; geom = undefined;
    if (text !== null) { summary.replaceChildren(); chart.replaceChildren(); }
  }
  function readout(index: number | undefined) {
    if (!shown || !geom) return;
    const point = shown.points[index ?? shown.points.length - 1]!, year = shown.range === "1Y" || shown.range === "5Y";
    nowRate.textContent = formatRate(point.rate); nowDate.textContent = dayText(point.date, year);
    if (index === undefined) { guide?.setAttribute("visibility", "hidden"); dot?.setAttribute("visibility", "hidden"); chart.removeAttribute("aria-valuenow"); chart.removeAttribute("aria-valuetext"); return; }
    const x = geom.xs[index]!, y = geom.ys[index]!;
    guide?.setAttribute("x1", String(x)); guide?.setAttribute("x2", String(x)); guide?.setAttribute("visibility", "visible");
    dot?.setAttribute("cx", String(x)); dot?.setAttribute("cy", String(y)); dot?.setAttribute("visibility", "visible");
    chart.setAttribute("aria-valuenow", String(index)); chart.setAttribute("aria-valuetext", `${nowDate.textContent}: ${nowRate.textContent}`);
  }
  function draw() {
    if (!shown) return;
    const { points } = shown, year = shown.range === "1Y" || shown.range === "5Y";
    const width = Math.round(chart.getBoundingClientRect().width) || 640, height = (window.innerWidth ?? 1000) <= 600 ? 180 : 220;
    const g = geom = geometry(points, width, height);
    const svg = node("svg", { viewBox: `0 0 ${width} ${height}`, width, height, class: "fx-hist-svg", "aria-hidden": "true", focusable: "false" });
    for (const tick of g.ticks) {
      svg.append(node("line", { class: "fx-hist-grid", x1: g.left, x2: g.right, y1: tick.y, y2: tick.y }));
      const label = node("text", { class: "fx-hist-tick", x: g.right + 6, y: tick.y + 4 }); label.textContent = tick.text; svg.append(label);
    }
    svg.append(node("path", { class: "fx-hist-area", d: g.area }), node("path", { class: "fx-hist-line", d: g.line }));
    const first = points[0]!.date, last = points.at(-1)!.date, middle = new Date((Date.parse(`${first}T00:00:00Z`) + Date.parse(`${last}T00:00:00Z`)) / 2).toISOString().slice(0, 10);
    for (const [date, x, anchor] of [[first, g.left, "start"], [middle, (g.left + g.right) / 2, "middle"], [last, g.right, "end"]] as const) {
      const label = node("text", { class: "fx-hist-date-label", x, y: height - 6, "text-anchor": anchor }); label.textContent = dayText(date, year); svg.append(label);
    }
    guide = node("line", { class: "fx-hist-guide", x1: 0, x2: 0, y1: g.top, y2: g.bottom, visibility: "hidden" });
    dot = node("circle", { class: "fx-hist-dot", r: 4, cx: 0, cy: 0, visibility: "hidden" });
    svg.append(guide, dot); chart.replaceChildren(svg);
    chart.setAttribute("aria-valuemin", "0"); chart.setAttribute("aria-valuemax", String(points.length - 1));
    readout(cursor);
  }
  function show(history: FxHistory) {
    if (history.points.length < 2) { say("Not enough data for this range."); return; }
    say(null); shown = history;
    const { points } = history, first = points[0]!, last = points.at(-1)!, year = history.range === "1Y" || history.range === "5Y";
    const change = changeOf(last.rate, first.rate), rates = points.map(point => point.rate);
    nowRate = make("span", { className: "fx-hist-rate" }); nowDate = make("span", { className: "fx-hist-date" });
    summary.replaceChildren(make("div", { className: "fx-hist-now" }, nowRate, nowDate),
      make("div", { className: "fx-hist-stats" },
        make("span", { className: "fx-hist-change", text: change.text, attrs: { "data-dir": change.direction } }), make("span", { className: "fx-hist-since", text: `since ${dayText(first.date, year)}${history.range === "5Y" ? " · weekly" : ""}` }),
        make("span", { className: "fx-hist-high", text: `High ${formatRate(Math.max(...rates))}` }), make("span", { className: "fx-hist-low", text: `Low ${formatRate(Math.min(...rates))}` })));
    chart.setAttribute("aria-label", `${history.base} to ${history.quote} daily rate, ${history.range}`);
    draw();
  }
  const key = () => `${base}/${quote}/${range}`;
  async function load() {
    if (!base || !quote) return;
    stop();
    const mine = ticket, wanted = key(), hit = cache.get(wanted);
    if (hit && now() - hit.at < FX_HISTORY_KEEP_MS) { show(hit.history); return; }
    if (!options.online()) { say("Reconnect to see the history."); return; }
    say("Loading history…");
    const abort = controller = new AbortController(); timer = setTimeout(() => abort.abort(), FX_HISTORY_WAIT_MS);
    try {
      const response = await transport("/api/fx-history", { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json", "X-Keyln-Client": "1" }, body: JSON.stringify({ base, quote, range }), signal: abort.signal });
      if (mine !== ticket) return;
      if (response.status === 401) { say("Reconnect to see the history."); return; }
      if (!response.ok) {
        const code = await response.json().then((body: { error?: { code?: unknown } }) => body?.error?.code, () => undefined);
        if (mine !== ticket) return;
        say(response.status === 409 && code === "FX_PAIR_NOT_PLACED" ? "Save the layout first." : "Your Mac could not reach the rate service.", response.status !== 409); return;
      }
      const body = await response.json() as { history?: unknown };
      if (mine !== ticket) return;
      const history = parseFxHistory(body.history);
      if (history.base !== base || history.quote !== quote || history.range !== range) throw new Error("Unexpected history.");
      cache.set(wanted, { history, at: now() }); while (cache.size > 40) cache.delete(cache.keys().next().value!);
      show(history);
    } catch { if (mine === ticket) say("Your Mac could not reach the rate service.", true); }
    finally { if (mine === ticket) { clearTimeout(timer); timer = undefined; if (controller === abort) controller = undefined; } }
  }
  function head() {
    title.textContent = `${base} → ${quote}`; names.textContent = `${fxName(base!)} to ${fxName(quote!)}`;
    chips.hidden = quotes.length < 2;
    chips.replaceChildren(...quotes.map(code => {
      const button = make("button", { className: "fx-hist-seg", text: code, attrs: { type: "button", "aria-pressed": String(code === quote), "aria-label": fxName(code) } });
      button.addEventListener("click", () => { if (quote !== code) { quote = code; head(); void load(); } });
      return button;
    }));
  }
  function close() { stop(); const was = dialog.open; base = quote = undefined; scrubbing = false; if (was) dialog.close(); }
  function at(event: { clientX: number }) {
    if (!shown || !geom) return;
    const x = event.clientX - chart.getBoundingClientRect().left; let best = 0;
    for (let i = 1; i < geom.xs.length; i++) if (Math.abs(geom.xs[i]! - x) < Math.abs(geom.xs[best]! - x)) best = i;
    cursor = best; readout(best);
  }
  const release = () => { scrubbing = false; if (cursor !== undefined) { cursor = undefined; readout(undefined); } };
  chart.addEventListener("pointerdown", event => { scrubbing = true; try { chart.setPointerCapture?.((event as PointerEvent).pointerId); } catch { /* a synthetic pointer */ } at(event as PointerEvent); });
  chart.addEventListener("pointermove", event => { if (scrubbing || (event as PointerEvent).pointerType === "mouse") at(event as PointerEvent); });
  for (const type of ["pointerup", "pointercancel", "pointerleave"]) chart.addEventListener(type, release);
  chart.addEventListener("blur", release);
  chart.addEventListener("keydown", raw => {
    const event = raw as KeyboardEvent; if (!shown) return;
    const last = shown.points.length - 1, current = cursor ?? last;
    const next = event.key === "ArrowLeft" ? current - (event.shiftKey ? 10 : 1) : event.key === "ArrowRight" ? current + (event.shiftKey ? 10 : 1) : event.key === "Home" ? 0 : event.key === "End" ? last : undefined;
    if (next === undefined) return;
    event.preventDefault(); cursor = Math.max(0, Math.min(last, next)); readout(cursor);
  });
  retry.addEventListener("click", () => { void load(); });
  el("fx-history-close").addEventListener("click", () => close());
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  dialog.addEventListener("close", () => { stop(); base = quote = undefined; });
  // A click outside the dialog's box (on the backdrop) closes it, like the close button.
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
  });
  window.addEventListener?.("resize", () => { if (dialog.open && shown) draw(); });
  return {
    isOpen: () => dialog.open === true,
    open(nextBase: FxCode, nextQuote: FxCode, list: readonly FxCode[]) {
      base = nextBase; quote = nextQuote; quotes = list.includes(nextQuote) ? [...list] : [nextQuote, ...list]; range = FX_HISTORY_DEFAULT_RANGE; mark(); head();
      if (!dialog.open) dialog.showModal();
      void load();
    },
    close,
    // Called with every render: Edit mode, or a saved layout that no longer shows the open pair, closes the dialog.
    sync(wants: readonly FxWant[], editing: boolean) {
      if (!dialog.open || !base || !quote) return;
      if (editing || !wants.some(want => want.base === base && want.quotes.includes(quote!))) close();
    },
  };
}
