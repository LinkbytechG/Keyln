import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { chmodSync, existsSync, lstatSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { privateDir } from "./store.js";
import { parseContinued, parsePermission, type Approvals, type ApprovalSource } from "./approvals.js";

// T127 (ADR-111): the approval socket. A tool's hook command posts here (curl --unix-socket); nothing else does. It is a separate private socket from management.sock:
// it can only submit and withdraw approval requests, never fetch a management login code, and it opens no TCP port.
export const approvalPath = (dir: string) => join(dir, "approval.sock");
export const MAX_APPROVAL_BODY = 512 * 1024;
const ALLOW = JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } });
const DENY = JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: "Denied from Keyln." } } });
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

export async function approvalSocket(dir: string, approvals: Approvals): Promise<() => Promise<void>> {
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
        empty(response, 204); return;
      }
      const parsed = parsePermission(source, body);
      if (!parsed) { approvals.skipped(source, ""); empty(response, 204); return; }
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
    approvals.shutdown();
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeIdleConnections();
    const cut = setTimeout(() => server.closeAllConnections(), 1000);
    await closed; clearTimeout(cut);
    if (existsSync(path) && lstatSync(path).ino === inode) unlinkSync(path);
  };
}
