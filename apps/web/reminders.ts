import { make } from "./widgets/dom.js";
import { parseReminderRef, type ReminderItem } from "../../packages/contracts/index.js";

// T130 (ADR-114): the AI task-done reminder (and, addendum, the notice that Claude Code is asking a question; the answer is given on the Mac, so the card is the same). A light card fixed at the top of the page: it is not a dialog and locks nothing (the keys stay clickable, also in Edit), and the
// approval card, which is modal and sits in the top layer, always stays above it. The newest reminder is shown, with "+N" for the others. Cancel is on the left and Jump on the
// right; Jump is hidden when the Host could not tell which Mac app the tool runs in. All of the text comes from another program, so it is only ever set through textContent.
// The Host decides what exists; this module shows the list it was given, hides a reminder when its time is up, and sends the two answers.
type Reply = { status: number; data: Record<string, unknown> } | undefined;
export interface RemindersOptions {
  host: HTMLElement;
  // A plain request, so a failure here never marks the connection lost.
  call: (url: string, body: unknown) => Promise<Reply>;
  now?: () => number;
}
const MAX_JUMP_NAME = 24;
export function createReminders(options: RemindersOptions) {
  const { host, call } = options, now = options.now ?? Date.now;
  host.hidden = true; host.setAttribute("role", "region"); host.setAttribute("aria-label", "AI reminder");
  const source = make("p", { id: "reminder-source", className: "reminder-source" }), project = make("span", { id: "reminder-project", className: "reminder-project" });
  const count = make("span", { id: "reminder-count", className: "reminder-count" });
  const summary = make("p", { id: "reminder-summary", className: "reminder-summary" }), note = make("p", { id: "reminder-note", className: "reminder-note", attrs: { role: "status" } });
  const cancel = make("button", { id: "reminder-cancel", className: "reminder-cancel quiet", text: "Cancel", attrs: { type: "button" } });
  const jump = make("button", { id: "reminder-jump", className: "reminder-jump solid", text: "Jump", attrs: { type: "button" }, hidden: true });
  const head = make("div", { className: "reminder-head" }, source, project, count), buttons = make("div", { className: "reminder-buttons" }, cancel, jump);
  host.replaceChildren(make("section", { className: "reminder-card" }, head, summary, note, buttons));
  let list: ReminderItem[] = [], shown: string | undefined, sending = false, expiry: ReturnType<typeof setTimeout> | undefined;
  const visible = () => list.filter(item => item.expiresAt > now());
  function paint() {
    clearTimeout(expiry); expiry = undefined;
    const items = visible(), item = items[items.length - 1];
    if (!item) { host.hidden = true; shown = undefined; sending = false; return; }
    if (shown !== item.id) { shown = item.id; sending = false; note.textContent = ""; }
    source.textContent = item.kind === "question" ? `${item.source} is asking` : `${item.source} finished`; project.textContent = item.project;
    count.textContent = items.length > 1 ? `+${items.length - 1}` : "";
    summary.textContent = item.summary; summary.hidden = !item.summary;
    jump.hidden = !item.app; jump.textContent = item.app && item.app.name.length <= MAX_JUMP_NAME ? `Jump to ${item.app.name}` : "Jump";
    cancel.disabled = sending; jump.disabled = sending;
    host.hidden = false;
    // The card goes away by itself when the newest reminder (or any other one) runs out of time.
    const next = Math.min(...items.map(entry => entry.expiresAt));
    expiry = setTimeout(paint, Math.max(0, next - now()) + 20); (expiry as { unref?: () => void }).unref?.();
  }
  async function send(path: "jump" | "dismiss") {
    const items = visible(), item = items[items.length - 1];
    if (!item || sending) return;
    sending = true; note.textContent = ""; paint();
    let reply: Reply;
    try { reply = await call(`/api/reminders/${path}`, parseReminderRef({ id: item.id })); } catch { reply = undefined; }
    // 409: the Host no longer has it (closed on another device, replaced, expired). Either way it is gone from here too.
    const code = reply?.status === 409 ? ((reply.data.error as { code?: unknown } | undefined)?.code) : undefined;
    if (reply?.status === 200 || (reply?.status === 409 && code !== "REMINDER_NO_APP")) { list = list.filter(entry => entry.id !== item.id); paint(); return; }
    if (shown !== item.id) return;
    sending = false;
    note.textContent = code === "REMINDER_NO_APP" ? "Keyln could not tell which app to open." : reply?.status === 503 ? "The Mac could not bring the app to the front." : "Could not reach the Mac. Try again.";
    paint();
  }
  cancel.addEventListener("click", () => { void send("dismiss"); });
  jump.addEventListener("click", () => { void send("jump"); });
  return {
    get open() { return !host.hidden; },
    /** The Host's current list (oldest first). Anything no longer in it is gone: jumped, closed elsewhere, replaced, withdrawn or expired. */
    apply(next: ReminderItem[]) { list = next.slice(); paint(); },
    /** The connection ended: this page cannot know what the Host holds, so it shows nothing until the list arrives again. */
    clear() { list = []; paint(); },
    destroy() { clearTimeout(expiry); },
  };
}
