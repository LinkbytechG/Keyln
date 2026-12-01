import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { chmodSync, constants, existsSync, lstatSync, unlinkSync } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { privateDir } from "./store.js";
import { parseContinued, parsePermission, parseQuestion, type Approvals, type ApprovalSource } from "./approvals.js";
import type { Reminders } from "./reminders.js";

// T127 (ADR-111): the approval socket. A tool's hook command posts here (curl --unix-socket); nothing else does. It is a separate private socket from management.sock:
// it can only submit and withdraw approval requests, never fetch a management login code, and it opens no TCP port.
export const approvalPath = (dir: string) => join(dir, "approval.sock");
export const MAX_APPROVAL_BODY = 512 * 1024;
const ALLOW = JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } });
const DENY = JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: "Denied from Keyln." } } });
// Codex runs PermissionRequest hooks before its own auto-review (approvals_reviewer "auto_review"), so a card would hold every request that auto-review used to pass on
// its own. The hook input does not say which reviewer the thread uses, but the thread's transcript does: each turn_context and thread_settings_applied line carries
// approvals_reviewer. This reads only the last such value from the end of the file; it returns undefined when the path is unusable or no value is found.
const REVIEWER = /"approvals_reviewer"\s*:\s*"([a-z_]{1,40})"/g;
const SCAN_CHUNK = 256 * 1024, SCAN_OVERLAP = 128, SCAN_MAX = 32 * 1024 * 1024;
export async function codexReviewer(transcript: unknown): Promise<string | undefined> {
  if (typeof transcript !== "string" || transcript.length > 4096 || !isAbsolute(transcript) || !transcript.endsWith(".jsonl")) return undefined;
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    file = await open(transcript, constants.O_RDONLY | constants.O_NONBLOCK); // O_NONBLOCK: a FIFO at that path must not hang the request.
    const stat = await file.stat();
    if (!stat.isFile()) return undefined;
    for (let end = stat.size, scanned = 0; end > 0 && scanned < SCAN_MAX; scanned += SCAN_CHUNK, end -= SCAN_CHUNK) {
      const start = Math.max(0, end - SCAN_CHUNK), length = Math.min(stat.size, end + SCAN_OVERLAP) - start;
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, start);
      let last: string | undefined;
      for (const match of buffer.subarray(0, bytesRead).toString("latin1").matchAll(REVIEWER)) last = match[1];
      if (last) return last;
    }
    return undefined;
  } catch { return undefined; }
  finally { await file?.close().catch(() => undefined); }
}
// T130 (ADR-114): the continued hook command (and Claude Code's permission command, for questions) adds the tool's process id (its sh's parent). Anything else in that header means no reminder, never an error.
function toolPid(header: string | string[] | undefined): number | undefined {
  if (typeof header !== "string" || !/^\d{1,8}$/.test(header)) return undefined;
  const pid = Number(header);
  return pid >= 2 && pid <= 99_999_999 ? pid : undefined;
}
class Rejected extends Error { constructor(readonly status: number) { super("rejected"); } }

async function readJson(request: IncomingMessage): Promise<unknown> {
  if (!/^application\/json(?:\s*;.*)?$/i.test(request.headers["content-type"] || "")) throw new Rejected(415);
  if (Number(request.headers["content-length"] || 0) > MAX_APPROVAL_BODY) throw new Rejected(413);
  let size = 0; const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_APPROVAL_BODY) throw new Rejected(413);
    chunks.push(Buffer.from(chunk));
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new Rejected(400); }
}
function empty(response: ServerResponse, status: number): void {
  if (response.headersSent || response.destroyed) return;
  response.writeHead(status, { "Content-Length": 0, Connection: "close" }); response.end();
}

export async function approvalSocket(dir: string, approvals: Approvals, reminders?: Reminders): Promise<() => Promise<void>> {
  privateDir(dir);
  const path = approvalPath(dir);
  if (Buffer.byteLength(path) > 103) throw new Error("The approval socket path is too long. Use a shorter private data directory.");
  if (existsSync(path)) {
    const stat = lstatSync(path);
    if (!stat.isSocket() || stat.uid !== process.getuid?.()) throw new Error("The approval socket path is not owned by this Host user. It was preserved.");
    unlinkSync(path); // Caller already holds the exclusive data-directory lock.
  }
  const server = createServer((request, response) => {
    void (async () => {
      const match = request.method === "POST" ? /^\/hooks\/(claude|codex)\/(permission|continued)$/.exec(request.url || "") : null;
      if (!match) throw new Rejected(404);
      const source: ApprovalSource = match[1] === "claude" ? "Claude Code" : "Codex";
      const body = await readJson(request);
      if (match[2] === "continued") {
        const event = parseContinued(body);
        if (event?.event === "PostToolUse") approvals.withdraw(source, event.session, { title: event.title, detail: event.detail });
        else if (event) approvals.withdraw(source, event.session);
        // T130: a finished turn becomes a reminder (the lookup is quick and never changes the answer); a new prompt takes the session's reminder back.
        if (event?.event === "Stop") await reminders?.arrived({ source, session: event.session, project: event.project, summary: event.summary, pid: toolPid(request.headers["x-keyln-pid"]) });
        else if (event?.event === "UserPromptSubmit") reminders?.withdraw(source, event.session);
        // The question was answered on the Mac: its notice goes. Only the question tool counts (a subagent of the same session may run other tools meanwhile).
        else if (event?.event === "PostToolUse" && event.tool === "AskUserQuestion") reminders?.withdraw(source, event.session, "question");
        empty(response, 204); return;
      }
      // T130 addendum: Claude Code asks the user a question. It is still answered only on the Mac (no answer from here, at once), but a device shows a notice to jump there.
      const question = source === "Claude Code" ? parseQuestion(body) : undefined;
      if (question) {
        approvals.skipped(source, "AskUserQuestion"); empty(response, 204);
        await reminders?.arrived({ source, session: question.session, project: question.project, summary: question.summary, pid: toolPid(request.headers["x-keyln-pid"]), kind: "question" });
        return;
      }
      const parsed = parsePermission(source, body);
      if (!parsed) { approvals.skipped(source, ""); empty(response, 204); return; }
      // Auto-review is on for this Codex thread: answer nothing at once and let Codex review it, as it did before the hook was installed. Unknown keeps the card.
      if (source === "Codex") {
        const reviewer = await codexReviewer((body as Record<string, unknown>).transcript_path);
        if (reviewer && reviewer !== "user") { approvals.autoReview(source, parsed.tool); empty(response, 204); return; }
      }
      const handle = approvals.submit(parsed);
      // The hook was cancelled (the tool answered first, or curl gave up): take the card down.
      response.once("close", () => { if (!response.writableEnded) handle.cancel(); });
      const outcome = await handle.outcome;
      if (response.destroyed || response.writableEnded) return;
      if (outcome === "allowed" || outcome === "denied") {
        const out = outcome === "allowed" ? ALLOW : DENY;
        response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(out) }); response.end(out);
      } else empty(response, 204);
    })().catch(error => {
      if (error instanceof Rejected) { empty(response, error.status); if (error.status === 413) request.destroy(); }
      else empty(response, 500);
    });
  });
  server.maxConnections = 64; server.requestTimeout = 10_000; server.headersTimeout = 10_000; server.keepAliveTimeout = 1000; server.maxRequestsPerSocket = 1;
  server.on("clientError", (_error, socket) => { socket.destroy(); });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, () => { chmodSync(path, 0o600); resolve(); }); });
  const inode = lstatSync(path).ino;
  return async () => {
    // Pending hooks get their (empty) answer first; only a connection that does not finish in a moment is cut.
    approvals.shutdown(); reminders?.shutdown();
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeIdleConnections();
    const cut = setTimeout(() => server.closeAllConnections(), 1000);
    await closed; clearTimeout(cut);
    if (existsSync(path) && lstatSync(path).ino === inode) unlinkSync(path);
  };
}
