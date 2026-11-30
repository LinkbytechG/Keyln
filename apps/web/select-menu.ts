// T41: a styled menu for the <select> fields of Edit. Native dropdowns look poor on Windows Edge with touch, and cannot be styled by the themes.
// The native <select> stays in the document, visually hidden, and remains the source of truth: code and tests keep reading and writing
// .value, .options and change events. A button shows the chosen option; opening it shows a listbox in the top layer (Popover API, with a
// fixed-position fallback), under or over the button by the room there is, or a bottom sheet on a phone (600px and below).
type Popover = HTMLElement & { showPopover?: () => void; hidePopover?: () => void };
// T129 (ADR-113): a select can ask for a search field above its list (the currency pickers have 161 entries). `match` ranks an option for the typed text
// (lower is better, null hides it; it is also asked with an empty text, where it says which options belong in the list at all), equal ranks keep the
// order of the select. `detail` is an optional muted label at the end of a row. The native select stays the source of truth: choosing still sets it and
// raises input and change, so everything that listens to the select works as before.
export interface SelectSearch {
  label: string; placeholder?: string; empty: string;
  match(query: string, option: HTMLOptionElement): number | null;
  detail?(option: HTMLOptionElement): string;
}
// The button of each enhanced select, so enhancing the same select twice gives the same button.
const buttons = new WeakMap<HTMLSelectElement, HTMLButtonElement>();
let counter = 0;

function descriptorOf(target: object, name: string): PropertyDescriptor | undefined {
  for (let node: object | null = target; node; node = Object.getPrototypeOf(node)) {
    const found = Object.getOwnPropertyDescriptor(node, name); if (found) return found;
  }
  return undefined;
}
// Setting .value, .selectedIndex or .disabled from code does not raise an event, so each is wrapped on the instance to refresh the button.
function mirror(select: HTMLSelectElement, name: "value" | "selectedIndex" | "disabled", after: () => void) {
  const found = descriptorOf(select, name); if (!found) return;
  let stored: unknown = found.value;
  Object.defineProperty(select, name, {
    configurable: true, enumerable: true,
    get(this: HTMLSelectElement) { return found.get ? found.get.call(this) : stored; },
    set(this: HTMLSelectElement, next: unknown) { if (found.set) found.set.call(this, next); else stored = next; after(); },
  });
}
const optionsOf = (select: HTMLSelectElement): HTMLOptionElement[] => Array.from((select.options ?? select.children ?? []) as ArrayLike<HTMLOptionElement>);
function chosenIndex(select: HTMLSelectElement, options: HTMLOptionElement[]): number {
  if (typeof select.selectedIndex === "number") return select.selectedIndex;
  return options.findIndex(option => option.value === select.value);
}

// Returns the button, or undefined where the page cannot hold one (no parent, or a minimal DOM): the native select is then left as it was.
export function enhanceSelect(select: HTMLSelectElement, search?: SelectSearch): HTMLButtonElement | undefined {
  const known = buttons.get(select); if (known) return known;
  if (!select.parentNode || typeof select.after !== "function" || typeof document.createElement !== "function") return undefined;
  const number = ++counter;
  if (!select.id) select.id = `select-${number}`;
  const button = document.createElement("button"), value = document.createElement("span"), chevron = document.createElement("span");
  button.type = "button"; button.id = `${select.id}-button`; button.className = "select-button";
  value.className = "select-value"; chevron.className = "select-chevron"; chevron.setAttribute("aria-hidden", "true");
  button.append(value, chevron);
  button.setAttribute("aria-haspopup", "listbox"); button.setAttribute("aria-expanded", "false");
  // The accessible name stays the label of the field (and the chosen text is read after it); a select without a label keeps its aria-label.
  const names: string[] = [];
  for (const label of Array.from(select.labels ?? [])) { if (!label.id) label.id = `${select.id}-label${names.length ? names.length : ""}`; names.push(label.id); }
  if (names.length) button.setAttribute("aria-labelledby", [...names, button.id].join(" "));
  else if (select.getAttribute("aria-label")) button.setAttribute("aria-label", select.getAttribute("aria-label")!);
  const described = select.getAttribute("aria-describedby"); if (described) button.setAttribute("aria-describedby", described);
  select.className = `${select.className ?? ""} select-native`.trim();
  select.tabIndex = -1; select.setAttribute("aria-hidden", "true");
  select.after(button);

  // `frame` is the positioned box; `list` the scrolling listbox (the same element, unless a search field sits above the list).
  let layer: Popover | undefined, frame: HTMLElement | undefined, list: HTMLElement | undefined, field: HTMLInputElement | undefined;
  let rows: HTMLElement[] = [], shown: number[] = [], active = -1, typed = "", typedAt = 0, query = "", composing = false;
  let dialog: Element | null = null;
  const listeners: [EventTarget, string, EventListener][] = [];
  const listen = (target: EventTarget, type: string, handler: EventListener) => { target.addEventListener(type, handler); listeners.push([target, type, handler]); };

  function refresh() {
    const options = optionsOf(select), index = chosenIndex(select, options);
    value.textContent = options[index]?.text ?? "";
    button.disabled = !!select.disabled;
    if (list) renderRows();
  }
  function ranked(options: HTMLOptionElement[]): number[] {
    if (!search) return options.map((_, index) => index);
    return options.map((option, index) => ({ index, rank: search.match(query, option) })).filter((row): row is { index: number; rank: number } => row.rank !== null)
      .sort((x, y) => x.rank - y.rank || x.index - y.index).map(row => row.index);
  }
  function renderRows(restart = false) {
    if (!list) return;
    const options = optionsOf(select), current = chosenIndex(select, options);
    list.replaceChildren(); rows = []; shown = ranked(options);
    let group: Element | null = null;
    for (const index of shown) {
      const option = options[index]!;
      const parent = (option.parentElement ?? null) as HTMLElement | null, inGroup = !search && parent && parent.tagName === "OPTGROUP" ? parent : null;
      if (inGroup !== group) {
        group = inGroup;
        if (inGroup) { const heading = document.createElement("div"); heading.className = "select-heading"; heading.setAttribute("role", "presentation"); heading.textContent = (inGroup as HTMLOptGroupElement).label ?? ""; list!.append(heading); }
      }
      const row = document.createElement("div"), check = document.createElement("span"), text = document.createElement("span");
      row.className = "select-option"; row.id = `${select.id}-option-${index}`; row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(index === current)); row.dataset.index = String(index);
      if (option.disabled) row.setAttribute("aria-disabled", "true");
      check.className = "select-check"; check.setAttribute("aria-hidden", "true"); check.textContent = "✓";
      text.className = "select-text"; text.textContent = option.text;
      row.append(check, text);
      const detail = search?.detail?.(option);
      if (detail) { const note = document.createElement("span"); note.className = "select-detail"; note.textContent = detail; row.append(note); }
      list!.append(row); rows[index] = row;
    }
    if (search && !shown.length) { const none = document.createElement("div"); none.className = "select-empty"; none.setAttribute("role", "presentation"); none.textContent = search.empty; list.append(none); }
    // Searching starts at the best match; a plain refresh keeps the active row while it is still listed.
    activate(!restart && shown.includes(active) ? active : !search || (shown.includes(current) && !query) ? current : shown[0] ?? -1);
  }
  const enabled = (index: number) => !!rows[index] && rows[index]!.getAttribute("aria-disabled") !== "true";
  // The row is brought into view by moving the list's own scroll (never the page): centered when the menu opens, the nearest edge while moving.
  function reveal(row: HTMLElement, center: boolean) {
    const box = list; if (!box) return;
    if (typeof row.offsetTop === "number" && box.clientHeight > 0) {
      const top = row.offsetTop, bottom = top + row.offsetHeight;
      if (center) box.scrollTop = top - (box.clientHeight - row.offsetHeight) / 2;
      else if (top < box.scrollTop) box.scrollTop = top;
      else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
    } else row.scrollIntoView?.({ block: center ? "center" : "nearest" });
  }
  function activate(index: number, center = false) {
    if (!list) return;
    active = index;
    rows.forEach((row, at) => { if (at === index) row.dataset.active = "true"; else delete row.dataset.active; });
    const row = rows[index];
    const owner = field ?? list;
    if (row) { owner.setAttribute("aria-activedescendant", row.id); reveal(row, center); } else owner.removeAttribute("aria-activedescendant");
  }
  // Moves along the rows as listed (best match first when searching); a start outside the list (-1, or past the end) goes to the first or last row.
  function step(from: number, direction: 1 | -1): number {
    const at = shown.indexOf(from);
    for (let pos = at >= 0 ? at + direction : direction > 0 ? 0 : shown.length - 1; pos >= 0 && pos < shown.length; pos += direction) if (enabled(shown[pos]!)) return shown[pos]!;
    return from;
  }
  function place() {
    if (!layer || !frame) return;
    const sheet = typeof window.matchMedia === "function" && window.matchMedia("(max-width:600px)").matches;
    if (sheet) { layer.dataset.sheet = "true"; return; }
    delete layer.dataset.sheet;
    if (typeof button.getBoundingClientRect !== "function") return;
    const rect = button.getBoundingClientRect(), vh = window.innerHeight || 800, vw = window.innerWidth || 1200;
    const width = Math.min(Math.max(rect.width, 200), vw - 16), below = vh - rect.bottom - 12, above = rect.top - 12;
    const natural = Math.min(frame.scrollHeight || 320, 320), up = below < natural && above > below;
    frame.style.width = `${width}px`; frame.style.left = `${Math.max(8, Math.min(rect.left, vw - width - 8))}px`;
    frame.style.maxHeight = `${Math.max(120, Math.min(320, up ? above : below))}px`;
    if (up) { frame.style.bottom = `${vh - rect.top + 4}px`; frame.style.top = "auto"; } else { frame.style.top = `${rect.bottom + 4}px`; frame.style.bottom = "auto"; }
  }
  function open() {
    if (layer || select.disabled) return;
    const next = document.createElement("div") as Popover, menu = document.createElement("div");
    next.className = "select-layer"; menu.id = `${select.id}-menu`;
    menu.setAttribute("role", "listbox"); menu.tabIndex = -1;
    if (names.length) menu.setAttribute("aria-labelledby", names.join(" ")); else if (select.getAttribute("aria-label")) menu.setAttribute("aria-label", select.getAttribute("aria-label")!);
    query = ""; composing = false; field = undefined;
    if (search) {
      const box = document.createElement("div"), input = document.createElement("input");
      box.className = "select-menu"; box.dataset.search = "true"; menu.className = "select-list"; menu.tabIndex = -1;
      input.type = "text"; input.className = "select-search"; input.id = `${select.id}-search`; input.value = ""; input.placeholder = search.placeholder ?? search.label;
      input.setAttribute("role", "combobox"); input.setAttribute("aria-label", search.label); input.setAttribute("aria-autocomplete", "list"); input.setAttribute("aria-expanded", "true");
      input.setAttribute("aria-controls", menu.id); input.setAttribute("autocomplete", "off"); input.setAttribute("autocapitalize", "off"); input.setAttribute("autocorrect", "off");
      input.setAttribute("spellcheck", "false"); input.setAttribute("enterkeyhint", "go");
      box.append(input, menu); next.append(box); frame = box; field = input;
    } else { menu.className = "select-menu"; next.append(menu); frame = menu; }
    layer = next; list = menu; active = -1;
    // Inside a modal dialog the page outside it is inert, so the menu has to live in the dialog; the top layer still puts it above everything.
    dialog = select.closest?.("dialog") ?? null;
    (dialog ?? document.body).append(next);
    if (typeof next.showPopover === "function") { next.setAttribute("popover", "manual"); try { next.showPopover(); } catch { /* Falls back to the fixed layer. */ } }
    renderRows(); place();
    // The list has its size only now (place() sets the max height), so the current option is revealed after it.
    activate(active, true);
    button.setAttribute("aria-expanded", "true");
    (field ?? menu).focus?.();
    listen(next, "click", event => { if (event.target === next) close(true); });
    listen(menu, "click", event => {
      const row = (event.target as HTMLElement | null)?.closest?.(".select-option") as HTMLElement | null | undefined;
      if (row) choose(Number(row.dataset.index));
    });
    listen(frame, "keydown", event => onKey(event as KeyboardEvent));
    if (field) {
      // The list follows the text as it is typed. While an input method is composing (Chinese pinyin and the like) the text is not final, so the list
      // is left alone until the composition ends.
      const input = field;
      listen(input, "compositionstart", () => { composing = true; });
      listen(input, "compositionend", () => { composing = false; query = input.value; renderRows(true); });
      listen(input, "input", () => { if (composing) return; query = input.value; renderRows(true); });
    }
    // Esc closes the menu only: the dialog under it must stay open.
    if (dialog) { listen(dialog, "cancel", event => { event.preventDefault(); close(true); }); listen(dialog, "close", () => close(false)); }
    listen(window, "resize", () => place());
  }
  function close(restore: boolean) {
    const done = layer; if (!done) return;
    for (const [target, type, handler] of listeners.splice(0)) target.removeEventListener?.(type, handler);
    try { done.hidePopover?.(); } catch { /* Not showing. */ }
    done.remove(); layer = undefined; frame = undefined; list = undefined; field = undefined; rows = []; shown = []; active = -1; dialog = null; query = ""; composing = false;
    button.setAttribute("aria-expanded", "false");
    if (restore) button.focus();
  }
  function choose(index: number) {
    const option = optionsOf(select)[index]; if (!option || option.disabled) return;
    if (typeof select.selectedIndex === "number") select.selectedIndex = index; else select.value = option.value;
    refresh(); close(true);
    select.dispatchEvent(new Event("input", { bubbles: true })); select.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function onKey(event: KeyboardEvent) {
    const key = event.key;
    // An input method that is composing owns the keys (arrows and Enter pick its candidates).
    if (field && (composing || event.isComposing || event.keyCode === 229)) return;
    if (key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (key === "Tab") { close(false); return; }
    if (key === "ArrowDown" || key === "ArrowUp") { event.preventDefault(); activate(step(active, key === "ArrowDown" ? 1 : -1)); return; }
    if (!field && (key === "Home" || key === "End")) { event.preventDefault(); activate(key === "Home" ? step(-1, 1) : step(rows.length, -1)); return; }
    if (key === "Enter" || (key === " " && !field)) { event.preventDefault(); if (enabled(active)) choose(active); return; }
    if (!field && key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Type-ahead: letters typed in quick succession jump to the next option that starts with them.
      const now = Date.now(); typed = now - typedAt > 700 ? key.toLowerCase() : typed + key.toLowerCase(); typedAt = now;
      const options = optionsOf(select), order = [...options.keys()].map(index => (index + Math.max(active, 0) + (typed.length === 1 ? 1 : 0)) % options.length);
      const hit = order.find(index => enabled(index) && options[index]!.text.toLowerCase().startsWith(typed));
      if (hit !== undefined) { event.preventDefault(); activate(hit); }
    }
  }
  button.addEventListener("click", () => { if (layer) close(true); else open(); });
  button.addEventListener("keydown", event => {
    if (layer || !["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) return;
    event.preventDefault(); open();
  });
  // A label click or code calling select.focus() lands on the hidden select: hand it to the visible button.
  select.addEventListener("focus", () => button.focus());
  select.addEventListener("click", event => event.preventDefault());
  mirror(select, "value", refresh); mirror(select, "selectedIndex", refresh); mirror(select, "disabled", refresh);
  const replace = select.replaceChildren;
  if (typeof replace === "function") select.replaceChildren = (...nodes: (Node | string)[]) => { replace.apply(select, nodes); refresh(); };
  if (typeof MutationObserver === "function") new MutationObserver(refresh).observe(select, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["disabled"] });
  buttons.set(select, button);
  refresh();
  return button;
}
