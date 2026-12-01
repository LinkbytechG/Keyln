import { randomUUID } from "node:crypto";
import { Fault, MAX_APPROVAL_DETAIL, MAX_APPROVALS, MAX_REMINDER_SUMMARY, type ApprovalItem } from "../../packages/contracts/index.js";

// T127 (ADR-111): AI permission approvals. Requests come from a tool's PermissionRequest hook (over the private approval socket), wait here in memory for a paired
// device to answer, and end as exactly one outcome. Only an explicit device "allow" for that request ever becomes an allow; every other ending leaves the tool's own prompt.
export const APPROVAL_TIMEOUT_MS = 120_000;
export type ApprovalSource = ApprovalItem["source"];
export type ApprovalOutcome = "allowed" | "denied" | "timeout" | "withdrawn" | "no-device" | "skipped" | "cancelled" | "auto-review";
export interface ApprovalRequest { source: ApprovalSource; session: string; tool: string; project: string; title: string; detail: string }
export interface ApprovalHandle { id: string | undefined; outcome: Promise<ApprovalOutcome>; cancel(): void }
interface Entry { item: ApprovalItem; session: string; tool: string; startedAt: number; settle: (outcome: ApprovalOutcome, deviceId?: string) => void }
export interface ApprovalsOptions { now?: () => number; timeoutMs?: number; max?: number; log?: (line: string) => void }

export class Approvals {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private viewers: () => boolean = () => false;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly max: number;
  private readonly log: (line: string) => void;
  constructor(options: ApprovalsOptions = {}) {
    this.now = options.now ?? Date.now; this.timeoutMs = options.timeoutMs ?? APPROVAL_TIMEOUT_MS; this.max = options.max ?? MAX_APPROVALS;
    this.log = options.log ?? (line => console.log(line));
  }
  /** Whether some paired device can currently show an approval (an open event connection on the protocol that carries them). */
  bind(online: () => boolean): void { this.viewers = online; }
  onChange(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private changed(): void { for (const listener of [...this.listeners]) { try { listener(); } catch { /* one broken listener must not stop the others */ } } }
  /** The pending approvals, oldest first. These are exactly the fields a device may see. */
  list(): ApprovalItem[] { return [...this.entries.values()].map(entry => ({ ...entry.item })); }
  private record(source: ApprovalSource, tool: string, outcome: ApprovalOutcome, startedAt: number, id = randomUUID(), deviceId?: string): void {
    // Never the command, path, content or project: only identifiers, the tool name and the outcome.
    try { this.log(JSON.stringify({ approvalId: id, source, tool, outcome, elapsedMs: Math.max(0, this.now() - startedAt), ...(deviceId ? { deviceId } : {}) })); } catch { /* logging never affects an approval */ }
  }
  /** A request that was not shown (unsupported tool, unusable input): logged only. */
  skipped(source: ApprovalSource, tool: string): void { this.record(source, tool, "skipped", this.now()); }
  /** A Codex request left to Codex's own auto-review: logged only. */
  autoReview(source: ApprovalSource, tool: string): void { this.record(source, tool, "auto-review", this.now()); }
  submit(request: ApprovalRequest): ApprovalHandle {
    const startedAt = this.now();
    const end = (outcome: ApprovalOutcome): ApprovalHandle => { this.record(request.source, request.tool, outcome, startedAt); return { id: undefined, outcome: Promise.resolve(outcome), cancel() { /* nothing is pending */ } }; };
    if (!this.viewers()) return end("no-device");
    if (this.entries.size >= this.max) return end("skipped");
    const id = randomUUID();
    const item: ApprovalItem = { id, source: request.source, project: request.project, title: request.title, detail: request.detail, createdAt: startedAt, expiresAt: startedAt + this.timeoutMs };
    let resolve!: (outcome: ApprovalOutcome) => void;
    const outcome = new Promise<ApprovalOutcome>(yes => { resolve = yes; });
    const timer = setTimeout(() => settle("timeout"), this.timeoutMs);
    timer.unref();
    const settle = (result: ApprovalOutcome, deviceId?: string) => {
      if (this.entries.get(id) !== entry) return;
      clearTimeout(timer); this.entries.delete(id);
      this.record(request.source, request.tool, result, startedAt, id, deviceId);
      resolve(result); this.changed();
    };
    const entry: Entry = { item, session: request.session, tool: request.tool, startedAt, settle };
    this.entries.set(id, entry);
    this.changed();
    return { id, outcome, cancel: () => settle("cancelled") };
  }
  /** A device's answer. The first answer for a request that is still pending and not expired wins; anything else is a conflict. */
  answer(id: string, decision: "allow" | "deny", deviceId: string): ApprovalOutcome {
    const entry = this.entries.get(id);
    if (!entry || entry.item.expiresAt <= this.now()) throw new Fault("APPROVAL_GONE", "This request was already answered, withdrawn or expired.", 409);
    const outcome: ApprovalOutcome = decision === "allow" ? "allowed" : "denied";
    entry.settle(outcome, deviceId);
    return outcome;
  }
  /** The tool went on without us: drop the pending approvals of this source and session, all of them or only the one for this tool call. */
  withdraw(source: ApprovalSource, session: string, match?: { title: string; detail: string }): number {
    let count = 0;
    for (const entry of [...this.entries.values()]) {
      if (entry.item.source !== source || entry.session !== session) continue;
      if (match && (entry.item.title !== match.title || entry.item.detail !== match.detail)) continue;
      entry.settle("withdrawn"); count++;
      if (match) break;
    }
    return count;
  }
  /** Ends every pending approval without a decision (the Host is stopping). */
  shutdown(): void { for (const entry of [...this.entries.values()]) entry.settle("withdrawn"); }
}

const MAX_FIELD = 4096;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max = MAX_FIELD): string | undefined => typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
const plain = (value: string) => value.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
const head = (value: string, lines: number) => { const all = value.split("\n"); return all.slice(0, lines).join("\n") + (all.length > lines ? `\n… (${all.length - lines} more lines)` : ""); };
const COMMAND_TOOLS = new Set(["Bash", "shell", "local_shell", "exec_command", "container.exec", "shell_command"]);
export function toolTitle(tool: string): string {
  if (COMMAND_TOOLS.has(tool)) return "Run a command";
  switch (tool) {
    case "Edit": case "MultiEdit": return "Edit a file";
    case "Write": return "Write a file";
    case "NotebookEdit": return "Edit a notebook";
    case "WebFetch": return "Fetch a web page";
    case "WebSearch": return "Search the web";
    case "Read": return "Read a file";
    case "apply_patch": return "Edit files";
  }
  return tool.startsWith("mcp__") ? `Use ${tool.slice(5).split("__").join(" › ")}` : `Use ${tool}`;
}
function commandText(input: Record<string, unknown>): string | undefined {
  const value = input.command ?? input.cmd;
  if (typeof value === "string") return value;
  return Array.isArray(value) && value.every(part => typeof part === "string") ? (value as string[]).join(" ") : undefined;
}
export function toolDetail(tool: string, input: unknown): string {
  const data = isObject(input) ? input : {};
  let detail: string | undefined;
  if (COMMAND_TOOLS.has(tool)) detail = commandText(data);
  else if (tool === "Edit" || tool === "MultiEdit" || tool === "Read" || tool === "NotebookEdit") {
    const path = text(data.file_path, 4000) ?? text(data.notebook_path, 4000);
    detail = path && tool === "Edit" && typeof data.new_string === "string" ? `${path}\n\n${head(data.new_string, 12)}` : path;
  } else if (tool === "Write") { const path = text(data.file_path, 4000); detail = path ? `${path}\n\n${head(typeof data.content === "string" ? data.content : "", 12)}` : undefined; }
  else if (tool === "WebFetch") detail = text(data.url, 4000);
  else if (tool === "WebSearch") detail = text(data.query, 4000);
  detail ??= JSON.stringify(input ?? null, null, 2) ?? "";
  detail = plain(detail);
  return detail.length > MAX_APPROVAL_DETAIL ? detail.slice(0, MAX_APPROVAL_DETAIL) + "…" : detail;
}
/** The last path segment of the working directory, or a neutral label. */
export function projectName(cwd: unknown): string {
  const segment = typeof cwd === "string" ? cwd.replace(/\/+$/, "").split("/").pop() ?? "" : "";
  const clean = plain(segment).trim().slice(0, 100);
  return clean || "this Mac";
}
/** What the hook posted, as a request to show, or undefined when it must not be shown (the tool then keeps its own prompt). */
export function parsePermission(source: ApprovalSource, body: unknown): ApprovalRequest | undefined {
  if (!isObject(body)) return undefined;
  const session = text(body.session_id, 256), tool = text(body.tool_name, 200);
  if (!session || !tool || /[\x00-\x1f\x7f]/.test(tool) || tool === "AskUserQuestion") return undefined;
  if (body.tool_input !== undefined && !isObject(body.tool_input)) return undefined;
  return { source, session, tool, project: projectName(body.cwd), title: plain(toolTitle(tool)).slice(0, 200), detail: toolDetail(tool, body.tool_input ?? {}) };
}
/**
 * T130 addendum (ADR-114): Claude Code's question tool (AskUserQuestion) is never answered from a device, but it becomes a notice: the session, the project and the first
 * question as one plain line (at most 200 characters). Undefined for anything else. Only the question text is read, never the options.
 */
export function parseQuestion(body: unknown): { session: string; project: string; summary: string } | undefined {
  if (!isObject(body) || body.tool_name !== "AskUserQuestion") return undefined;
  const session = text(body.session_id, 256);
  if (!session) return undefined;
  const questions = isObject(body.tool_input) && Array.isArray(body.tool_input.questions) ? body.tool_input.questions : [];
  const first = questions.find(isObject) as Record<string, unknown> | undefined;
  return { session, project: projectName(body.cwd), summary: replySummary(first?.question) };
}
/** T130 (ADR-114): the first non-empty line of the tool's last reply as plain text, at most 200 characters ("" when there is none). */
export function replySummary(message: unknown): string {
  if (typeof message !== "string") return "";
  const line = plain(message).split("\n").map(part => part.replace(/\s+/g, " ").trim()).find(part => part.length > 0) ?? "";
  if (line.length <= MAX_REMINDER_SUMMARY) return line;
  const cut = line.slice(0, MAX_REMINDER_SUMMARY - 1), last = cut.charCodeAt(cut.length - 1);
  return (last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut) + "…"; // never end on half of a surrogate pair
}
/** What a "continued" hook says: the tool call went on (PostToolUse) or the turn ended or restarted (Stop, UserPromptSubmit). A Stop also carries what a reminder shows. */
export function parseContinued(body: unknown): { event: "PostToolUse"; session: string; tool: string; title: string; detail: string } | { event: "Stop"; session: string; project: string; summary: string } | { event: "UserPromptSubmit"; session: string } | undefined {
  if (!isObject(body)) return undefined;
  const session = text(body.session_id, 256);
  if (!session) return undefined;
  if (body.hook_event_name === "Stop") return { event: "Stop", session, project: projectName(body.cwd), summary: replySummary(body.last_assistant_message) };
  if (body.hook_event_name === "UserPromptSubmit") return { event: "UserPromptSubmit", session };
  if (body.hook_event_name !== "PostToolUse") return undefined;
  const tool = text(body.tool_name, 200);
  if (!tool || /[\x00-\x1f\x7f]/.test(tool) || (body.tool_input !== undefined && !isObject(body.tool_input))) return undefined;
  return { event: "PostToolUse", session, tool, title: plain(toolTitle(tool)).slice(0, 200), detail: toolDetail(tool, body.tool_input ?? {}) };
}
