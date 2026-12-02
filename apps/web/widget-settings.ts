import { PAGES_SIZE_BOUNDS, DEFAULT_PAGES_SIZE, MAX_PAGES_COLUMNS, NARROW_MAX_WIDTH, pagesWidthPercent, DISPLAY_FORMS, isPages, locate, type Config, type DisplayWidget, type PagesWidget, type PagesSize, type Widget } from "../../packages/contracts/index.js";
import { FX_CURRENCIES, FX_MAX_LINES, FX_MAX_PAIRS, FX_MAX_QUOTES, fxName, fxPairsOf, fxRatesOf, type FxCode, type FxPair } from "../../packages/contracts/fx-rates.js";
import { fxPickerSearch } from "./fx-search.js";
import { enhanceSelect } from "./select-menu.js";
import { renamePage, resizeWidget, rebuildPagesColumns, setWidgetLines } from "./page-layout.js";
import { flowLayout } from "./page-view.js";
import { WIDGET_TYPES, tierAfterFormChange } from "./library.js";
import type { PagesColumnsInfo } from "./console.js";

// T63 (ADR-064): the parts of the settings card that are not about a key or a group. A display widget (result, activity, clock, text, Refresh) has its form and, for
// Text, its words. A Pages widget has its list of pages (name, order, delete, add).
const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const copy = (config: Config): Config => JSON.parse(JSON.stringify(config));
interface Options {
  view: () => Config | undefined;
  widget: () => Widget | undefined;
  editable: () => boolean;
  apply: (next: Config, selectedId?: string, coalesce?: string) => void;
  say: (value: string) => void;
  invalidChanged: () => void;
  pagesGeometry: (id: string) => { size: { w: number; h: number }; widthPx: number; contentWidthPx: number; gapPx: number } | undefined;
  // T91: what the keys-per-row setting did on this screen (the side that applies, whether it was lifted to the widest item or held at 44px).
  pagesColumns?: (id: string) => PagesColumnsInfo | undefined;
  pages: { add: (pagesId: string) => boolean; remove: (pagesId: string, pageId: string) => void; move: (pagesId: string, pageId: string, step: -1 | 1) => boolean };
}
export function createWidgetSettings(options: Options) {
  let formsKey = "", rowsKey = "";
  const invalid = new Map<string, { w: string; h: string }>();
  // T91: the text of a keys-per-row field that is not a whole number from 1 to 16, per Pages widget; it blocks Save like a bad size (ADR-084).
  type Side = "wide" | "narrow";
  const SIDES: readonly Side[] = ["wide", "narrow"], invalidColumns = new Map<string, Partial<Record<Side, string>>>();
  const sideNow = (): Side => typeof window.innerWidth === "number" && window.innerWidth > 0 && window.innerWidth <= NARROW_MAX_WIDTH ? "narrow" : "wide";
  const rows = new Map<string, HTMLInputElement>(), formButtons = new Map<string, HTMLButtonElement>();
  const display = () => { const widget = options.widget(); return widget && !isPages(widget) && "form" in widget ? widget : undefined; };
  const pages = (): PagesWidget | undefined => { const widget = options.widget(); return widget && isPages(widget) ? widget : undefined; };
  function setSize(size: PagesSize, coalesce?: string) {
    const widget = pages(), config = options.view(); if (!widget || !config || !options.editable()) return;
    invalid.delete(widget.id); const next = copy(config), target = locate(next, widget.id)!.widget as PagesWidget;
    target.size = size;
    options.apply(next, widget.id, coalesce);
  }
  const bounded = (n: number, max = 3840) => Math.max(1, Math.min(max, Math.round(n)));
  for (const [axis, modes] of [["w", ["fixed", "fill", "percent"]], ["h", ["fixed", "fill"]]] as const) for (const mode of modes) {
    el(`pages-${axis === "w" ? "width" : "height"}-${mode}`).addEventListener("click", () => {
      const widget = pages(); if (!widget) return;
      if ((axis === "w" ? widget.size?.w.mode : widget.size?.h.mode) === mode || !widget.size && mode === "fill") return;
      const size = { ...(widget.size ?? DEFAULT_PAGES_SIZE) }, actual = options.pagesGeometry(widget.id);
      if (!actual) { options.say("Pages geometry is not available yet."); return; }
      if (axis === "w") size.w = mode === "fixed" ? { mode, u: bounded(actual.size.w) } : mode === "fill" ? { mode, min: 240 } : { mode: "percent", pct: bounded(pagesWidthPercent(actual.widthPx, actual.contentWidthPx, actual.gapPx), 100) };
      else size.h = mode === "fixed" ? { mode, u: bounded(actual.size.h) } : { mode: "fill", min: 240 };
      setSize(size);
    });
  }
  for (const pct of [25, 33, 50, 67, 75, 100]) el(`pages-percent-${pct}`).addEventListener("click", () => {
    const widget = pages(); if (widget) setSize({ ...(widget.size ?? DEFAULT_PAGES_SIZE), w: { mode: "percent", pct } });
  });
  for (const id of ["pages-width", "pages-height"]) el(id).addEventListener("input", () => {
    const widget = pages(); if (!widget || !options.editable()) return;
    const size = { ...(widget.size ?? DEFAULT_PAGES_SIZE) };
    const w = el<HTMLInputElement>("pages-width").value, h = el<HTMLInputElement>("pages-height").value;
    const valid = (v: string, max: number) => /^\d+$/.test(v) && Number.isSafeInteger(Number(v)) && Number(v) >= 1 && Number(v) <= max;
    if (!valid(w, size.w.mode === "percent" ? 100 : PAGES_SIZE_BOUNDS.max.w) || !valid(h, PAGES_SIZE_BOUNDS.max.h)) { invalid.set(widget.id, { w, h }); options.invalidChanged(); return; }
    size.w = size.w.mode === "fixed" ? { mode: "fixed", u: Number(w) } : size.w.mode === "fill" ? { mode: "fill", min: Number(w) } : { mode: "percent", pct: Number(w) };
    size.h = size.h.mode === "fixed" ? { mode: "fixed", u: Number(h) } : { mode: "fill", min: Number(h) };
    setSize(size, `pages-size:${widget.id}:${id}`);
  });
  // T93 (ADR-084): changing the number from A to B rewrites the order of the pages so every item keeps its cell (rebuildPagesColumns). A "session" is one stretch of editing a field:
  // it remembers the draft as it was before the first keystroke and the count in force then (A), and every keystroke rebuilds from THAT, not from the previous preview, so typing
  // "1" then "0" for 10 goes 9 to 10 and never 9 to 1 to 10. The session ends when the field commits (change or blur), when Auto is chosen, or when anything else changed the draft.
  const nominal = (trial: Widget[], columns: number) => flowLayout(trial, 2000, "standard", 8, 14, 0, 0, columns).placements;
  interface Session { id: string; side: Side; base: Config; from: number | undefined; last: string; serial: number }
  let session: Session | undefined, serial = 0;
  const movedNote = new Map<string, { json: string; text: string }>();
  function setColumns(side: Side, value: number | undefined, coalesce?: string, rebuild?: { base: Config; from: number | undefined }) {
    const widget = pages(), config = options.view(); if (!widget || !config || !options.editable()) return;
    const pending = invalidColumns.get(widget.id);
    if (pending) { delete pending[side]; if (!Object.keys(pending).length) invalidColumns.delete(widget.id); }
    let next = copy(rebuild?.base ?? config), target = locate(next, widget.id)!.widget as PagesWidget;
    const columns = { ...target.columns };
    if (value === undefined) delete columns[side]; else columns[side] = value;
    if (Object.keys(columns).length) target.columns = columns; else delete target.columns;
    let note = "";
    if (rebuild && rebuild.from !== undefined && value !== undefined && value !== rebuild.from) {
      const done = rebuildPagesColumns(next, widget.id, rebuild.from, value, nominal);
      next = done.config;
      const total = done.moved.reduce((sum, entry) => sum + entry.count, 0), group = locate(next, widget.id)!.widget as PagesWidget;
      if (total) note = `${total} key${total === 1 ? "" : "s"} moved to the end of ${group.pages.length === 1 ? "the page" : `their pages: ${done.moved.map(entry => `${entry.page || "Unnamed"} (${entry.count})`).join(", ")}`}.`;
    }
    options.apply(next, widget.id, coalesce);
    const view = options.view();
    if (note && view) movedNote.set(widget.id, { json: JSON.stringify(view), text: note }); else movedNote.delete(widget.id);
    options.invalidChanged();
    if (session && view) session.last = JSON.stringify(view);
  }
  for (const side of SIDES) {
    // Auto is a toggle: from Auto the field takes the number of columns the page has now (or 8 wide, 4 narrow); from a number it goes back to Auto. Going to Auto never rebuilds.
    // From Auto the count on show is A when this is the side in use here; the field then starts at that count (at most 16), so only a count above 16 moves anything.
    el(`pages-columns-${side}-auto`).addEventListener("click", () => {
      const widget = pages(), config = options.view(); if (!widget || !config || !options.editable()) return;
      session = undefined;
      if (widget.columns?.[side] !== undefined) { setColumns(side, undefined); return; }
      const info = options.pagesColumns?.(widget.id), shown = info && info.side === side ? info.applied : undefined, guess = shown ?? (side === "wide" ? 8 : 4);
      setColumns(side, Math.max(1, Math.min(MAX_PAGES_COLUMNS, guess)), undefined, shown === undefined ? undefined : { base: config, from: shown });
    });
    el(`pages-columns-${side}`).addEventListener("input", () => {
      const widget = pages(), config = options.view(); if (!widget || !config || !options.editable() || widget.columns?.[side] === undefined) return;
      const text = el<HTMLInputElement>(`pages-columns-${side}`).value;
      if (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > MAX_PAGES_COLUMNS) { invalidColumns.set(widget.id, { ...invalidColumns.get(widget.id), [side]: text }); options.invalidChanged(); return; }
      // The same session while the draft is exactly what the last keystroke made; any other change starts again from the draft as it is.
      if (!session || session.id !== widget.id || session.side !== side || session.last !== JSON.stringify(config)) session = { id: widget.id, side, base: copy(config), from: widget.columns[side], last: JSON.stringify(config), serial: ++serial };
      setColumns(side, Number(text), `pages-columns:${widget.id}:${side}:${session.serial}`, { base: session.base, from: session.from });
    });
    for (const name of ["change", "blur"]) el(`pages-columns-${side}`).addEventListener(name, () => { session = undefined; });
  }
  function setForm(form: string) {
    const widget = display(), config = options.view(); if (!widget || !config || !options.editable() || widget.form === form) return;
    try {
      const next = copy(config), target = locate(next, widget.id)!.widget as DisplayWidget;
      target.form = form;
      // T132 (ADR-116): the exchange-rate forms keep different fields; switching carries the currencies over.
      if (target.kind === "fx-rates" && form === "pairs" && target.base && target.quotes) { target.pairs = fxPairsOf(target.base, target.quotes); delete target.base; delete target.quotes; }
      else if (target.kind === "fx-rates" && form === "rates" && target.pairs) { const rates = fxRatesOf(target.pairs); target.base = rates.base; target.quotes = rates.quotes; delete target.pairs; delete target.spacing; }
      const tier = tierAfterFormChange(target.kind, form, target.size);
      options.apply(tier === target.size ? next : resizeWidget(next, widget.id, tier), widget.id);
      el("display-message").textContent = "";
    } catch (error) { el("display-message").textContent = (error as Error).message; }
  }
  el("display-text").addEventListener("input", () => {
    const widget = display(), config = options.view(); if (!widget || widget.kind !== "text" || !config || !options.editable()) return;
    const next = copy(config), target = locate(next, widget.id)!.widget as DisplayWidget;
    target.text = el<HTMLInputElement>("display-text").value;
    options.apply(next, widget.id, "text");
  });
  // T128 (ADR-112): the exchange-rate widget's currencies. Choosing a base that is already shown swaps it with the old base, so the list stays valid and keeps its length.
  const fx = (): DisplayWidget | undefined => { const widget = display(); return widget?.kind === "fx-rates" && widget.form !== "pairs" && widget.base && widget.quotes ? widget : undefined; };
  function setFx(change: (base: FxCode, quotes: FxCode[]) => { base: FxCode; quotes: FxCode[] }) {
    const widget = fx(), config = options.view(); if (!widget || !config || !options.editable()) return;
    const result = change(widget.base!, [...widget.quotes!]);
    if (!result.quotes.length || result.quotes.length > FX_MAX_QUOTES || result.quotes.includes(result.base) || new Set(result.quotes).size !== result.quotes.length) return;
    const next = copy(config), target = locate(next, widget.id)!.widget as DisplayWidget;
    target.base = result.base; target.quotes = result.quotes;
    options.apply(next, widget.id);
  }
  const fxBase = el<HTMLSelectElement>("fx-base"), fxAdd = el<HTMLSelectElement>("fx-add");
  // T129 (ADR-113): both pickers have a search field (code, English name, Chinese names).
  enhanceSelect(fxBase, fxPickerSearch); enhanceSelect(fxAdd, fxPickerSearch);
  fxBase.addEventListener("change", () => {
    const code = fxBase.value as FxCode;
    setFx((base, quotes) => code === base ? { base, quotes } : quotes.includes(code) ? { base: code, quotes: quotes.map(item => item === code ? base : item) } : { base: code, quotes });
  });
  fxAdd.addEventListener("change", () => {
    const code = fxAdd.value as FxCode; fxAdd.value = "";
    if (code) setFx((base, quotes) => quotes.length >= FX_MAX_QUOTES || quotes.includes(code) || code === base ? { base, quotes } : { base, quotes: [...quotes, code] });
  });
  const opt = (text: string, value: string) => { const node = document.createElement("option"); node.value = value; node.textContent = text; return node; };
  let fxKey = "";
  function fxRows(widget: DisplayWidget, saving: boolean) {
    const base = widget.base!, quotes = widget.quotes!, key = JSON.stringify([widget.id, base, quotes, saving]);
    if (key === fxKey) return; fxKey = key;
    const text = (code: string) => `${code} · ${fxName(code)}`;
    fxBase.replaceChildren(...FX_CURRENCIES.map(currency => opt(text(currency.code), currency.code)));
    fxBase.value = base; fxBase.disabled = saving;
    fxAdd.replaceChildren(opt(quotes.length >= FX_MAX_QUOTES ? `${FX_MAX_QUOTES} currencies shown` : "Add a currency…", ""), ...FX_CURRENCIES.filter(currency => currency.code !== base && !quotes.includes(currency.code)).map(currency => opt(text(currency.code), currency.code)));
    fxAdd.value = ""; fxAdd.disabled = saving || quotes.length >= FX_MAX_QUOTES;
    el("fx-quotes").replaceChildren(...quotes.map((code, index) => {
      const row = document.createElement("li"), name = document.createElement("span");
      row.className = "fx-quote-row"; row.dataset.code = code; name.className = "fx-quote-name"; name.textContent = text(code);
      const button = (caption: string, label: string, run: () => void, disabled: boolean) => {
        const node = document.createElement("button");
        node.type = "button"; node.className = "pages-row-button"; node.textContent = caption; node.setAttribute("aria-label", `${label} ${code}`);
        node.disabled = disabled || saving; node.addEventListener("click", () => { if (!node.disabled) run(); });
        return node;
      };
      row.append(name,
        button("↑", "Move up", () => setFx((b, q) => { const at = q.indexOf(code); if (at > 0) [q[at - 1], q[at]] = [q[at]!, q[at - 1]!]; return { base: b, quotes: q }; }), index === 0),
        button("↓", "Move down", () => setFx((b, q) => { const at = q.indexOf(code); if (at >= 0 && at < q.length - 1) [q[at + 1], q[at]] = [q[at]!, q[at + 1]!]; return { base: b, quotes: q }; }), index === quotes.length - 1),
        button("Remove", "Remove", () => setFx((b, q) => ({ base: b, quotes: q.filter(item => item !== code) })), quotes.length <= 1));
      return row;
    }));
    el("fx-limit-note").textContent = quotes.length >= FX_MAX_QUOTES ? `Up to ${FX_MAX_QUOTES} currencies. Remove one to add another.` : "";
  }
  // T132 (ADR-116): the pairs form's list. "From" only sets the base of the next pair; choosing a currency in "Add pair to" adds the pair at once (like Add currency).
  const fxPairsWidget = (): DisplayWidget | undefined => { const widget = display(); return widget?.kind === "fx-rates" && widget.form === "pairs" && widget.pairs ? widget : undefined; };
  const pairFrom = el<HTMLSelectElement>("fx-pair-from"), pairTo = el<HTMLSelectElement>("fx-pair-to");
  enhanceSelect(pairFrom, fxPickerSearch); enhanceSelect(pairTo, fxPickerSearch);
  let pairsKey = "", fromCode: FxCode | undefined, fromWidget = "";
  const pairText = (pair: FxPair) => `${pair.base}/${pair.quote}`;
  function setPairs(change: (pairs: FxPair[]) => FxPair[]) {
    const widget = fxPairsWidget(), config = options.view(); if (!widget || !config || !options.editable()) return;
    const result = change(widget.pairs!.map(pair => ({ ...pair })));
    if (!result.length || result.length > FX_MAX_PAIRS || result.some(pair => pair.base === pair.quote) || new Set(result.map(pairText)).size !== result.length) return;
    const next = copy(config), target = locate(next, widget.id)!.widget as DisplayWidget;
    target.pairs = result;
    options.apply(next, widget.id);
  }
  // Changing "From" changes no layout, only which currencies "Add pair to" offers.
  pairFrom.addEventListener("change", () => { fromCode = pairFrom.value as FxCode; const widget = fxPairsWidget(); if (widget) pairRows(widget, false); });
  pairTo.addEventListener("change", () => {
    const code = pairTo.value as FxCode, from = fromCode; pairTo.value = "";
    if (code && from) setPairs(pairs => pairs.length >= FX_MAX_PAIRS || code === from || pairs.some(pair => pair.base === from && pair.quote === code) ? pairs : [...pairs, { base: from, quote: code }]);
  });
  // T133 (ADR-117): compact spacing is saved on the widget only when it is on.
  const pairCompact = el<HTMLInputElement>("fx-pair-compact");
  pairCompact.addEventListener("change", () => {
    const widget = fxPairsWidget(), config = options.view(); if (!widget || !config || !options.editable()) return;
    const next = copy(config), target = locate(next, widget.id)!.widget as DisplayWidget;
    if (pairCompact.checked) target.spacing = "compact"; else delete target.spacing;
    options.apply(next, widget.id);
  });
  function pairRows(widget: DisplayWidget, saving: boolean) {
    pairCompact.checked = widget.spacing === "compact"; pairCompact.disabled = saving;
    const pairs = widget.pairs!;
    // "From" starts at the last pair's base for each widget and then keeps what the user chose.
    if (fromWidget !== widget.id || !fromCode) { fromWidget = widget.id; fromCode = pairs[pairs.length - 1]?.base ?? "USD"; }
    const from = fromCode, key = JSON.stringify([widget.id, pairs, from, saving]);
    if (key === pairsKey) return; pairsKey = key;
    const text = (code: string) => `${code} · ${fxName(code)}`, full = pairs.length >= FX_MAX_PAIRS;
    pairFrom.replaceChildren(...FX_CURRENCIES.map(currency => opt(text(currency.code), currency.code)));
    pairFrom.value = from; pairFrom.disabled = saving;
    pairTo.replaceChildren(opt(full ? `${FX_MAX_PAIRS} pairs shown` : "Add a pair…", ""), ...FX_CURRENCIES.filter(currency => currency.code !== from && !pairs.some(pair => pair.base === from && pair.quote === currency.code)).map(currency => opt(text(currency.code), currency.code)));
    pairTo.value = ""; pairTo.disabled = saving || full;
    el("fx-pairs").replaceChildren(...pairs.map((pair, index) => {
      const label = `${pair.base} to ${pair.quote}`;
      const row = document.createElement("li"), name = document.createElement("span");
      row.className = "fx-quote-row"; row.dataset.pair = pairText(pair); name.className = "fx-quote-name"; name.textContent = `${pair.base} → ${pair.quote}`; name.title = `${fxName(pair.base)} to ${fxName(pair.quote)}`;
      const button = (caption: string, verb: string, run: () => void, disabled: boolean) => {
        const node = document.createElement("button");
        node.type = "button"; node.className = "pages-row-button"; node.textContent = caption; node.setAttribute("aria-label", `${verb} ${label}`);
        node.disabled = disabled || saving; node.addEventListener("click", () => { if (!node.disabled) run(); });
        return node;
      };
      const at = (list: FxPair[]) => list.findIndex(item => pairText(item) === pairText(pair));
      row.append(name,
        button("↑", "Move up", () => setPairs(list => { const i = at(list); if (i > 0) [list[i - 1], list[i]] = [list[i]!, list[i - 1]!]; return list; }), index === 0),
        button("↓", "Move down", () => setPairs(list => { const i = at(list); if (i >= 0 && i < list.length - 1) [list[i + 1], list[i]] = [list[i]!, list[i + 1]!]; return list; }), index === pairs.length - 1),
        button("Remove", "Remove", () => setPairs(list => list.filter(item => pairText(item) !== pairText(pair))), pairs.length <= 1));
      return row;
    }));
    el("fx-pair-note").textContent = full ? `Up to ${FX_MAX_PAIRS} pairs. Remove one to add another.` : "";
  }
  // T134 (ADR-118): how many rate rows the exchange-rate widget is sized for (− and +, 1-16). A widget still on M or L counts from what it lists. The canvas
  // handle on its bottom edge does the same by dragging.
  const linesOf = (widget: DisplayWidget) => widget.lines ?? Math.max(1, Math.min(FX_MAX_LINES, widget.pairs?.length ?? widget.quotes?.length ?? 1));
  function stepLines(step: number) {
    const widget = display(), config = options.view(); if (!widget || widget.kind !== "fx-rates" || !config || !options.editable()) return;
    const next = Math.max(1, Math.min(FX_MAX_LINES, linesOf(widget) + step));
    if (widget.lines === next) return;
    try { options.apply(setWidgetLines(config, widget.id, next), widget.id); el("display-message").textContent = ""; } catch (error) { el("display-message").textContent = (error as Error).message; }
  }
  el("fx-lines-less").addEventListener("click", () => stepLines(-1));
  el("fx-lines-more").addEventListener("click", () => stepLines(1));
  el("pages-add").addEventListener("click", () => { const widget = pages(); if (widget && options.editable()) options.pages.add(widget.id); });
  function pageRows(widget: PagesWidget) {
    const key = JSON.stringify([widget.id, widget.pages.map(page => page.id)]);
    if (key === rowsKey) return;
    rowsKey = key; rows.clear();
    el("pages-list").replaceChildren(...widget.pages.map((page, index) => {
      const row = document.createElement("li"), name = document.createElement("input");
      row.className = "pages-row"; row.dataset.pageId = page.id;
      name.type = "text"; name.maxLength = 40; name.value = page.name; name.autocomplete = "off"; name.className = "pages-name";
      name.setAttribute("aria-label", `Name of page ${index + 1}`);
      name.addEventListener("input", () => {
        const config = options.view(); if (!config || !options.editable()) return;
        try { options.apply(renamePage(config, widget.id, page.id, name.value), widget.id, `page:${page.id}`); } catch (error) { options.say((error as Error).message); }
      });
      const make = (caption: string, label: string, run: () => void, disabled: boolean) => {
        const button = document.createElement("button");
        button.type = "button"; button.className = "pages-row-button"; button.textContent = caption; button.setAttribute("aria-label", `${label} ${page.name || `page ${index + 1}`}`);
        button.disabled = disabled; button.addEventListener("click", () => { if (!button.disabled) run(); });
        return button;
      };
      row.append(name,
        make("↑", "Move up", () => options.pages.move(widget.id, page.id, -1), index === 0),
        make("↓", "Move down", () => options.pages.move(widget.id, page.id, 1), index === widget.pages.length - 1),
        make("Delete", "Delete", () => options.pages.remove(widget.id, page.id), widget.pages.length <= 1));
      rows.set(page.id, name);
      return row;
    }));
  }
  return {
    load() { const widget = display(); if (widget?.kind === "text") el<HTMLInputElement>("display-text").value = widget.text ?? ""; },
    reset() { formsKey = ""; rowsKey = ""; fxKey = ""; pairsKey = ""; fromCode = undefined; fromWidget = ""; rows.clear(); invalid.clear(); invalidColumns.clear(); session = undefined; movedNote.clear(); },
    get invalid() { return invalid.size > 0 || invalidColumns.size > 0; },
    get firstInvalidId() { return (invalid.keys().next().value ?? invalidColumns.keys().next().value) as string | undefined; },
    // Puts the cursor in the field that blocks Save.
    focusInvalid() {
      const id = this.firstInvalidId;
      if (id && invalid.has(id)) el<HTMLInputElement>("pages-width").focus();
      else { const side = SIDES.find(name => id && invalidColumns.get(id)?.[name] !== undefined); if (side) el<HTMLInputElement>(`pages-columns-${side}`).focus(); }
    },
    prune(config: Config) { for (const id of [...invalid.keys()]) if (!locate(config, id)) invalid.delete(id); for (const id of [...invalidColumns.keys()]) if (!locate(config, id)) invalidColumns.delete(id); },
    clearInvalid() { const had = invalid.size > 0 || invalidColumns.size > 0; invalid.clear(); invalidColumns.clear(); const size = pages()?.size ?? DEFAULT_PAGES_SIZE;
      el<HTMLInputElement>("pages-width").value = String(size.w.mode === "fixed" ? size.w.u : size.w.mode === "fill" ? size.w.min : size.w.pct);
      el<HTMLInputElement>("pages-height").value = String(size.h.mode === "fixed" ? size.h.u : size.h.min);
      for (const side of SIDES) { const n = pages()?.columns?.[side]; el<HTMLInputElement>(`pages-columns-${side}`).value = n === undefined ? "" : String(n); }
      return had; },
    // Shows the section the selected widget needs, and nothing else.
    render(isDisplay: boolean, isPagesView: boolean, saving: boolean) {
      el("display-settings").hidden = !isDisplay; el("pages-settings").hidden = !isPagesView;
      const widget = display();
      if (isDisplay && widget) {
        const key = `${widget.id}/${widget.kind}`;
        if (key !== formsKey) {
          formsKey = key; formButtons.clear();
          // T132: the form names live with the widget types (the old lookup in the top-level types never matched, so buttons showed raw form ids).
          const names = WIDGET_TYPES.find(type => type.key === widget.kind)?.forms ?? [];
          el("display-forms").replaceChildren(...DISPLAY_FORMS[widget.kind].map(form => {
            const button = document.createElement("button");
            button.type = "button"; button.className = "form-choice"; button.dataset.form = form; button.textContent = names.find(entry => entry.form === form)?.name ?? form;
            button.setAttribute("aria-pressed", "false"); button.addEventListener("click", () => setForm(form));
            formButtons.set(form, button); return button;
          }));
        }
        for (const [form, button] of formButtons) { button.setAttribute("aria-pressed", String(form === widget.form)); button.disabled = saving; }
        el("display-form-field").hidden = DISPLAY_FORMS[widget.kind].length < 2;
        el("display-text-field").hidden = widget.kind !== "text";
        el("fx-height-field").hidden = widget.kind !== "fx-rates";
        if (widget.kind === "fx-rates") {
          const lines = widget.lines;
          el("fx-lines-value").textContent = lines ? `${lines} ${lines === 1 ? "row" : "rows"}` : "Fixed size";
          el<HTMLButtonElement>("fx-lines-less").disabled = saving || lines === 1;
          el<HTMLButtonElement>("fx-lines-more").disabled = saving || lines === FX_MAX_LINES;
        }
        const fxWidget = fx();
        el("fx-settings").hidden = !fxWidget;
        if (fxWidget) fxRows(fxWidget, saving); else fxKey = "";
        const pairsWidget = fxPairsWidget();
        el("fx-pair-settings").hidden = !pairsWidget;
        if (pairsWidget) pairRows(pairsWidget, saving); else pairsKey = "";
        el<HTMLInputElement>("display-text").disabled = saving;
      }
      const group = pages();
      if (isPagesView && group) {
        const pending = invalid.get(group.id), size = group.size ?? DEFAULT_PAGES_SIZE;
        for (const [axis, modes] of [["width", ["fixed", "fill", "percent"]], ["height", ["fixed", "fill"]]] as const) {
          const value = axis === "width" ? size.w : size.h;
          for (const mode of modes) { const button = el<HTMLButtonElement>(`pages-${axis}-${mode}`); button.setAttribute("aria-pressed", String(value.mode === mode)); button.disabled = saving; }
          const input = el<HTMLInputElement>(`pages-${axis}`), key = axis === "width" ? "w" : "h";
          const text = pending?.[key] ?? String(value.mode === "fixed" ? value.u : value.mode === "fill" ? value.min : value.pct);
          if (document.activeElement !== input && input.value !== text) input.value = text;
          input.min = "1"; input.max = value.mode === "percent" ? "100" : "3840";
          input.setAttribute("aria-invalid", String(!!pending)); input.disabled = saving;
          el(`pages-${axis}-label`).textContent = value.mode === "fill" ? "Minimum (u)" : value.mode === "percent" ? "Percent" : `${axis === "width" ? "Width" : "Height"} (u)`;
        }
        el("pages-percent-presets").hidden = size.w.mode !== "percent";
        for (const pct of [25, 33, 50, 67, 75, 100]) {
          const button = el<HTMLButtonElement>(`pages-percent-${pct}`);
          button.setAttribute("aria-pressed", String(size.w.mode === "percent" && size.w.pct === pct));
          button.disabled = saving;
        }
        // T91: keys per row. The row for this screen's side is marked; the notes only speak about that row.
        const info = options.pagesColumns?.(group.id), side = info?.side ?? sideNow(), bad = invalidColumns.get(group.id);
        for (const name of SIDES) {
          const fixed = group.columns?.[name] !== undefined, input = el<HTMLInputElement>(`pages-columns-${name}`), toggle = el<HTMLButtonElement>(`pages-columns-${name}-auto`);
          toggle.setAttribute("aria-pressed", String(!fixed)); toggle.disabled = saving;
          const text = bad?.[name] ?? (fixed ? String(group.columns![name]) : "");
          if (document.activeElement !== input && input.value !== text) input.value = text;
          input.disabled = saving || !fixed; input.setAttribute("aria-invalid", String(bad?.[name] !== undefined));
          el(`pages-columns-${name}-row`).dataset.active = String(name === side);
        }
        el("pages-columns-side").textContent = `This screen: ${side}`;
        const notes: string[] = [];
        if (group.columns?.[side] === undefined) notes.push("Auto: the Grid size decides how many keys fit in a row.");
        else if (info) {
          if (info.raised) notes.push(`The widest item needs ${info.applied} columns, so this row uses ${info.applied}.`);
          if (info.floored) notes.push("Keys would be narrower than 44px here, so they stay 44px and the page scrolls sideways.");
        }
        const moved = movedNote.get(group.id), json = moved ? JSON.stringify(options.view()) : "";
        if (moved && moved.json === json) notes.unshift(moved.text); else if (moved) movedNote.delete(group.id);
        el("pages-columns-note").textContent = notes.join(" ");
        el("pages-columns-error").textContent = bad && Object.keys(bad).length ? `Enter a whole number from 1 to ${MAX_PAGES_COLUMNS}, or choose Auto.` : "";
        el("pages-size-error").textContent = pending ? "Enter whole numbers within the allowed range (1–3840u or 1–100%)." : "";
        el<HTMLButtonElement>("pages-add").disabled = saving || group.pages.length >= 16;
        pageRows(group);
        for (const [id, input] of rows) { const page = group.pages.find(item => item.id === id); if (page && document.activeElement !== input && input.value !== page.name) input.value = page.name; }
      } else rowsKey = "";
    },
    focusPage(pageId: string) { rows.get(pageId)?.focus(); },
  };
}
