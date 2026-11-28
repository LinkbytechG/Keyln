import { make } from "./widgets/dom.js";
import { parseApprovalAnswer, type ApprovalItem } from "../../packages/contracts/index.js";

// T127 (ADR-111): the AI permission approval card. While the Host has requests waiting, a modal card covers the page (Use and Edit; the Edit draft is kept) and the keys
// cannot be tapped. The oldest request is shown first with "1 of N"; Deny is on the left and Allow on the right. All of the text comes from another program, so it is
// only ever set through textContent. The Host decides what is still pending; this module only shows the list and sends the answers.
// The host is a <dialog> opened with showModal(), so the card goes to the top layer above any other modal dialog already open (theme, App picker, icon
// library…); a plain fixed overlay would sit underneath those and could not be answered.
export const ARMING_MS = 350, RESULT_MS = 2500;
type Reply = { status: number; data: Record<string, unknown> } | undefined;
export interface ApprovalsOptions {
  host: HTMLElement;
  // A small status line for the result of an answer ("Allowed", "Denied", "Already answered or expired"); it stays visible after the card closes.
  toast: HTMLElement;
  // The answer goes through a plain request, so a failure here never marks the connection lost.
  call: (url: string, body: unknown) => Promise<Reply>;
  // Called when the card opens or closes, so the page can lock and unlock the keys behind it.
  lock: (open: boolean) => void;
  now?: () => number;
}
export function createApprovals(options: ApprovalsOptions) {
  const { host, toast, call, lock } = options, now = options.now ?? Date.now;
  host.className = "approval-overlay"; host.hidden = true;
  host.setAttribute("role", "alertdialog"); host.setAttribute("aria-modal", "true"); host.setAttribute("aria-labelledby", "approval-title"); host.setAttribute("aria-describedby", "approval-detail");
  const source = make("p", { id: "approval-source", className: "approval-source" }), count = make("span", { id: "approval-count", className: "approval-count" });
  const title = make("h2", { id: "approval-title" }), detail = make("pre", { id: "approval-detail", className: "approval-detail", attrs: { tabindex: "0" } });
  const timer = make("p", { id: "approval-timer", className: "approval-timer" }), note = make("p", { id: "approval-note", className: "approval-note", attrs: { role: "status" } });
  const deny = make("button", { id: "approval-deny", className: "approval-deny quiet", text: "Deny", attrs: { type: "button" } });
  const allow = make("button", { id: "approval-allow", className: "approval-allow solid", text: "Allow once", attrs: { type: "button" } });
  const head = make("div", { className: "approval-head" }, source, count), buttons = make("div", { className: "approval-buttons" }, deny, allow);
  host.replaceChildren(make("section", { className: "approval-card" }, head, title, detail, timer, note, buttons));
  toast.hidden = true;
  // Escape must not close the card: it would hide a request that is still waiting. Only an answer or the Host's list closes it.
  host.addEventListener("cancel", event => event.preventDefault());
  // Chrome lets Escape close a modal dialog anyway when there was no user activation since it opened (close watchers), so a card closed while requests
  // are still waiting is opened again at once; otherwise the keys would stay locked behind a card nobody can see.
  host.addEventListener("close", () => { if (open && list.length) queueMicrotask(() => { if (open && list.length) show(true); }); });
  const dialog = host as HTMLElement & { open?: boolean; showModal?: () => void; close?: () => void };
  function show(visible: boolean) {
    host.hidden = !visible;
    if (visible && typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
    else if (!visible && typeof dialog.close === "function" && dialog.open) dialog.close();
  }
  let list: ApprovalItem[] = [], shown: string | undefined, armedAt = 0, sending = false, tick: ReturnType<typeof setInterval> | undefined, armTimer: ReturnType<typeof setTimeout> | undefined, toastTimer: ReturnType<typeof setTimeout> | undefined, open = false;

  // While a card is open the rest of the page sits under its backdrop, so the result line moves into the dialog and back out when the card closes.
  const toastHome = toast.parentNode;
  function placeToast() {
    const parent: (Node & { append?: (node: Node) => void }) | null = open ? host : toastHome;
    if (parent && toast.parentNode !== parent && typeof parent.append === "function") parent.append(toast);
  }
  function say(message: string) {
    clearTimeout(toastTimer); toast.textContent = message; toast.hidden = false; placeToast();
    toastTimer = setTimeout(() => { toast.hidden = true; }, RESULT_MS);
  }
  function remaining(item: ApprovalItem) { return Math.max(0, Math.ceil((item.expiresAt - now()) / 1000)); }
  function paintButtons() { const armed = now() >= armedAt; deny.disabled = sending || !armed; allow.disabled = sending || !armed; }
  function paintTimer() { const item = list[0]; if (item) timer.textContent = remaining(item) > 0 ? `Expires in ${remaining(item)} s` : "Expired. The tool will ask in its own window."; }
  function paint() {
    const item = list[0];
    if (!item) {
      if (open) { open = false; show(false); placeToast(); clearInterval(tick); tick = undefined; clearTimeout(armTimer); shown = undefined; lock(false); }
      return;
    }
    source.textContent = `${item.source} · ${item.project}`;
    count.textContent = list.length > 1 ? `1 of ${list.length}` : "";
    title.textContent = item.title; detail.textContent = item.detail;
    if (shown !== item.id) {
      // A different request just came up: ignore taps for a moment, so a touch meant for what was under the card cannot answer it.
      shown = item.id; sending = false; note.textContent = ""; detail.scrollTop = 0;
      armedAt = now() + ARMING_MS; clearTimeout(armTimer); armTimer = setTimeout(paintButtons, ARMING_MS + 10);
    }
    paintTimer(); paintButtons();
    if (!open) {
      open = true; show(true); placeToast(); lock(true); tick = setInterval(paintTimer, 500);
      deny.focus?.();
    }
  }
  async function answer(decision: "allow" | "deny") {
    const item = list[0];
    if (!item || sending || now() < armedAt) return;
    sending = true; paintButtons(); note.textContent = "";
    let reply: Reply;
    try { reply = await call("/api/approvals/answer", parseApprovalAnswer({ id: item.id, decision })); } catch { reply = undefined; }
    if (reply?.status === 200 || reply?.status === 409) {
      say(reply.status === 200 ? (decision === "allow" ? "Allowed" : "Denied") : "Already answered or expired");
      list = list.filter(entry => entry.id !== item.id); paint(); return;
    }
    if (list[0]?.id !== item.id) return;
    sending = false; note.textContent = "Could not reach the Mac. Try again."; paintButtons();
  }
  deny.addEventListener("click", () => { void answer("deny"); });
  allow.addEventListener("click", () => { void answer("allow"); });
  host.addEventListener("keydown", event => {
    const key = (event as KeyboardEvent).key;
    if (key === "Tab") { event.preventDefault(); const next = document.activeElement === deny ? allow : deny; next.focus?.(); }
  });
  return {
    get open() { return open; },
    /** The Host's current list (oldest first). Anything no longer in it is gone: answered elsewhere, withdrawn or expired. */
    apply(next: ApprovalItem[]) {
      const previous = list[0];
      list = next.slice();
      if (previous && !list.some(item => item.id === previous.id) && !sending) say("Already answered or expired");
      paint();
    },
    /** The connection ended: the Host forgets nothing, but this page cannot know, so it shows nothing until the list arrives again. */
    clear() { list = []; sending = false; paint(); },
    destroy() { clearInterval(tick); clearTimeout(armTimer); clearTimeout(toastTimer); },
  };
}
