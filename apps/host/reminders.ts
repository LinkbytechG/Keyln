import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { appId, Fault, MAX_REMINDER_SUMMARY, MAX_REMINDERS, type ReminderItem } from "../../packages/contracts/index.js";

// T130 (ADR-114): AI task-done reminders, and (addendum) a notice that Claude Code is asking a question that is answered on the Mac. A tool's Stop hook (over the approval socket) says a turn ended; the Host finds the Mac app the tool runs in, skips the reminder when that
// app is already in front, and otherwise keeps one reminder per tool session in memory for a paired device to show. "Jump" brings that app to the front; nothing else is done on the Mac.
export const REMINDER_TTL_MS = 300_000;
export type ReminderSource = ReminderItem["source"];
export type ReminderOutcome = "shown" | "watching" | "no-pid" | "jumped" | "dismissed" | "expired" | "replaced" | "withdrawn" | "dropped";
export interface ReminderApp { bundleId: string; name: string }
export type ReminderKind = "done" | "question";
export interface ReminderRequest { source: ReminderSource; session: string; project: string; summary: string; pid: number | undefined; kind?: ReminderKind }
interface Entry { item: ReminderItem; session: string; bundleId: string | undefined; settle: (outcome: ReminderOutcome, quiet?: boolean) => void }
export interface RemindersOptions {
  now?: () => number; ttlMs?: number; max?: number; log?: (line: string) => void;
  /** Finds the Mac app a process runs in (default: the process tree). */
  resolve?: (pid: number) => Promise<ReminderApp | undefined>;
  /** The bundle id of the app that is in front on the Mac right now, or undefined when that is not known. */
  frontmost?: () => string | undefined;
}

export class Reminders {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  // Stop starts a lookup that takes a moment; a newer Stop or a UserPromptSubmit of the same session during it makes the older one stale.
  private readonly latest = new Map<string, number>();
  private serial = 0;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly max: number;
  private readonly log: (line: string) => void;
  private readonly resolve: (pid: number) => Promise<ReminderApp | undefined>;
  private readonly frontmost: () => string | undefined;
  constructor(options: RemindersOptions = {}) {
    this.now = options.now ?? Date.now; this.ttlMs = options.ttlMs ?? REMINDER_TTL_MS; this.max = options.max ?? MAX_REMINDERS;
    this.log = options.log ?? (line => console.log(line)); this.resolve = options.resolve ?? (pid => resolveApp(pid)); this.frontmost = options.frontmost ?? (() => undefined);
  }
  onChange(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private changed(): void { for (const listener of [...this.listeners]) { try { listener(); } catch { /* one broken listener must not stop the others */ } } }
  /** The reminders to show, oldest first. These are exactly the fields a device may see (the bundle id is not one of them). */
  list(): ReminderItem[] { return [...this.entries.values()].map(entry => ({ ...entry.item, ...(entry.item.app ? { app: { ...entry.item.app } } : {}) })); }
  private record(id: string, source: ReminderSource, outcome: ReminderOutcome, hasApp: boolean, kind: ReminderKind): void {
    // Never the summary, project, path or bundle id: only identifiers, the kind, the outcome and whether an app was found.
    try { this.log(JSON.stringify({ reminderId: id, source, kind, outcome, hasApp })); } catch { /* logging never affects a reminder */ }
  }
  private key(source: ReminderSource, session: string) { return `${source}\n${session}`; }
  /** A Stop (or a question) for a tool session. Never throws: a lookup that fails only means no reminder or no Jump. */
  async arrived(request: ReminderRequest): Promise<void> {
    try {
      const { source, session } = request, kind = request.kind ?? "done", key = this.key(source, session), ticket = ++this.serial;
      if (request.pid === undefined) { this.record(randomUUID(), source, "no-pid", false, kind); return; }
      this.latest.set(key, ticket);
      let app: ReminderApp | undefined;
      try { app = await this.resolve(request.pid); } catch { app = undefined; }
      if (this.latest.get(key) !== ticket) { this.record(randomUUID(), source, "withdrawn", !!app, kind); return; }
      this.latest.delete(key);
      let front: string | undefined;
      try { front = this.frontmost(); } catch { front = undefined; }
      if (app && front === app.bundleId) { this.record(randomUUID(), source, "watching", true, kind); return; }
      this.add({ source, session, kind, project: request.project, summary: request.summary, ...(app ? { app } : {}) });
    } catch { /* a reminder is a convenience: nothing here may change the hook's answer */ }
  }
  add(request: { source: ReminderSource; session: string; kind?: ReminderKind; project: string; summary: string; app?: ReminderApp }): string {
    const startedAt = this.now(), id = randomUUID(), kind = request.kind ?? "done";
    // One reminder per tool session: the newer one replaces the older one (a single change event for both).
    const old = [...this.entries.values()].find(entry => entry.item.source === request.source && entry.session === request.session);
    if (old) old.settle("replaced", true);
    while (this.entries.size >= this.max) { const oldest = this.entries.values().next().value as Entry | undefined; if (!oldest) break; oldest.settle("dropped", true); }
    // Every device rejects the whole list if one item breaks the contract, so the text is made to fit here whatever the caller passed.
    const fit = (value: string, max: number) => value.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").slice(0, max);
    const project = fit(request.project, 200).trim() || "this Mac", appName = request.app ? fit(request.app.name, 80).trim() : "";
    const item: ReminderItem = { id, source: request.source, ...(kind === "question" ? { kind } : {}), project, summary: fit(request.summary, MAX_REMINDER_SUMMARY), ...(appName ? { app: { name: appName } } : {}), createdAt: startedAt, expiresAt: startedAt + this.ttlMs };
    const hasApp = !!item.app;
    const timer = setTimeout(() => entry.settle("expired"), this.ttlMs);
    timer.unref();
    const entry: Entry = {
      item, session: request.session, bundleId: item.app ? request.app?.bundleId : undefined,
      settle: (outcome, quiet = false) => {
        if (this.entries.get(id) !== entry) return;
        clearTimeout(timer); this.entries.delete(id); this.record(id, request.source, outcome, hasApp, kind);
        if (!quiet) this.changed();
      },
    };
    this.entries.set(id, entry);
    this.record(id, request.source, "shown", hasApp, kind);
    this.changed();
    return id;
  }
  /** The app a Jump for this reminder would bring to the front. A reminder that is gone or expired is a conflict; one without an app cannot be jumped to. */
  target(id: string): string {
    const entry = this.entries.get(id);
    if (!entry || entry.item.expiresAt <= this.now()) throw new Fault("REMINDER_GONE", "This reminder was already closed or expired.", 409);
    if (!entry.bundleId) throw new Fault("REMINDER_NO_APP", "Keyln could not tell which Mac app this reminder came from.", 409);
    return entry.bundleId;
  }
  /** The device jumped (the app is in front now): the reminder is done. */
  take(id: string): boolean { const entry = this.entries.get(id); if (!entry) return false; entry.settle("jumped"); return true; }
  /** The device closed the reminder. Nothing happens on the Mac. */
  dismiss(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || entry.item.expiresAt <= this.now()) throw new Fault("REMINDER_GONE", "This reminder was already closed or expired.", 409);
    entry.settle("dismissed");
  }
  /** The tool went on (a new prompt, or with only: "question", the question was answered): drop this session's reminder, and any lookup still running for it. */
  withdraw(source: ReminderSource, session: string, only?: ReminderKind): number {
    this.latest.delete(this.key(source, session));
    let count = 0;
    for (const entry of [...this.entries.values()]) if (entry.item.source === source && entry.session === session && (!only || (entry.item.kind ?? "done") === only)) { entry.settle("withdrawn"); count++; }
    return count;
  }
  /** Ends every reminder (the Host is stopping). */
  shutdown(): void { this.latest.clear(); for (const entry of [...this.entries.values()]) entry.settle("withdrawn"); }
}

// ---- finding the Mac app a process runs in ----
export interface ProcessRow { ppid: number; comm: string }
/** `ps -A -o pid=,ppid=,comm=` as a table. A line that does not look like a process is skipped. */
export function parseProcessTable(text: string): Map<number, ProcessRow> {
  const table = new Map<number, ProcessRow>();
  for (const line of text.split("\n")) {
    const match = /^\s*(\d{1,10})\s+(\d{1,10})\s+(\S.*?)\s*$/.exec(line);
    if (match) table.set(Number(match[1]), { ppid: Number(match[2]), comm: match[3]! });
  }
  return table;
}
const MAX_DEPTH = 64;
const APP_EXECUTABLE = /^(\/.*?\.app)\/(?:.*\/)?Contents\/MacOS\/[^/]+$/;
/**
 * Walks from the process up through its parents (at most 64 levels) and returns the .app bundle path of the OUTERMOST ancestor (closest to launchd) whose executable lives in
 * `X.app/Contents/MacOS/`. A helper app nested inside another app (Codex inside ChatGPT.app) therefore resolves to the app the user knows. The path is cut at the first ".app" segment.
 */
export function outermostApp(pid: number, table: ReadonlyMap<number, ProcessRow>): string | undefined {
  let found: string | undefined; const seen = new Set<number>();
  for (let current = pid, depth = 0; depth < MAX_DEPTH && current > 1 && !seen.has(current); depth++) {
    seen.add(current);
    const row = table.get(current); if (!row) break;
    const match = APP_EXECUTABLE.exec(row.comm);
    if (match) found = match[1];
    current = row.ppid;
  }
  return found;
}
const plain = (value: string) => value.replace(/[\x00-\x1f\x7f]/g, "").trim();
/** The bundle id and display name an app's Info.plist declares, or undefined when it has none that is usable. */
export function appFromInfo(path: string, info: unknown): ReminderApp | undefined {
  if (!info || typeof info !== "object" || Array.isArray(info)) return undefined;
  const data = info as Record<string, unknown>;
  let bundleId: string;
  try { bundleId = appId(data.CFBundleIdentifier); } catch { return undefined; }
  const candidates = [data.CFBundleDisplayName, data.CFBundleName, basename(path).replace(/\.app$/, "")];
  for (const candidate of candidates) if (typeof candidate === "string") { const name = plain(candidate).slice(0, 80); if (name) return { bundleId, name }; }
  return undefined;
}
export interface ResolveDeps { ps?: () => Promise<string>; info?: (appPath: string) => Promise<unknown> }
const run = (file: string, args: string[], maxBuffer: number) => new Promise<string>((resolve, reject) => {
  execFile(file, args, { timeout: 2000, killSignal: "SIGKILL", maxBuffer }, (error, stdout) => error ? reject(error) : resolve(stdout));
});
const defaultPs = () => run("/bin/ps", ["-A", "-o", "pid=,ppid=,comm="], 8 * 1024 * 1024);
const defaultInfo = async (appPath: string) => JSON.parse(await run("/usr/bin/plutil", ["-convert", "json", "-o", "-", `${appPath}/Contents/Info.plist`], 1024 * 1024)) as unknown;
/** The Mac app the process (the AI tool) runs in, or undefined when none is found or anything fails. */
export async function resolveApp(pid: number, deps: ResolveDeps = {}): Promise<ReminderApp | undefined> {
  try {
    const path = outermostApp(pid, parseProcessTable(await (deps.ps ?? defaultPs)()));
    return path ? appFromInfo(path, await (deps.info ?? defaultInfo)(path)) : undefined;
  } catch { return undefined; }
}
