import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Fault } from "../../packages/contracts/index.js";
import { atomicBytes } from "./store.js";

// T127 (ADR-111): installs and removes Keyln's PermissionRequest hooks in Claude Code's settings.json and Codex's hooks.json. It edits only entries whose command
// names Keyln's approval socket, keeps everything else as it was and refuses a file whose structure it does not understand. It never touches Codex's config.toml.
export type ApprovalTool = "claude" | "codex";
export const APPROVAL_TOOLS: readonly ApprovalTool[] = ["claude", "codex"];
const NAMES: Record<ApprovalTool, string> = { claude: "Claude Code", codex: "Codex" };
const EVENTS = ["PermissionRequest", "PostToolUse", "Stop", "UserPromptSubmit"] as const;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const PERMISSION_TIMEOUT_SECONDS = 150, CONTINUED_TIMEOUT_SECONDS = 10;

export interface HookRow { tool: ApprovalTool; name: string; path: string; status: "installed" | "not-installed" | "unreadable"; reason?: string; note?: string; outdated?: boolean }
export interface HookChange { changed: boolean; warning?: string }
type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
/** Single-quotes a value for sh (the default data directory contains a space). */
export const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export function hookCommands(tool: ApprovalTool, socketPath: string): { permission: string; continued: string } {
  // T130 (ADR-114): the continued command also tells the Host which process is the tool ($PPID of the hook's sh; double quotes so sh expands it) to find the app a reminder jumps to.
  const command = (seconds: number, route: string, extra = "") => `curl -sf --unix-socket ${shellQuote(socketPath)} --max-time ${seconds} -X POST -H 'Content-Type: application/json'${extra} --data-binary @- http://keyln/hooks/${tool}/${route} || true`;
  // T130 addendum: Claude Code's permission command sends it too, for the notice of a question. Codex's is unchanged (it has no question tool that reaches this hook).
  const pid = ' -H "X-Keyln-Pid: $PPID"';
  return { permission: command(140, "permission", tool === "claude" ? pid : ""), continued: command(3, "continued", pid) };
}

export class ApprovalHooks {
  constructor(readonly socketPath: string, private readonly env: NodeJS.ProcessEnv = process.env, private readonly home: string = homedir()) {}
  path(tool: ApprovalTool): string {
    // Deliberately not CLAUDE_CONFIG_DIR or CODEX_HOME: the background service does not see the user's shell environment.
    return tool === "claude" ? this.env.KEYLN_CLAUDE_SETTINGS || join(this.home, ".claude", "settings.json") : this.env.KEYLN_CODEX_HOOKS || join(this.home, ".codex", "hooks.json");
  }
  private ours(tool: ApprovalTool, hook: unknown): boolean {
    return isObject(hook) && typeof hook.command === "string" && hook.command.includes(shellQuote(this.socketPath)) && hook.command.includes(`/hooks/${tool}/`);
  }
  private desired(tool: ApprovalTool, event: (typeof EVENTS)[number]): Json {
    const commands = hookCommands(tool, this.socketPath), permission = event === "PermissionRequest";
    return { ...(permission || event === "PostToolUse" ? { matcher: "*" } : {}), hooks: [{ type: "command", command: permission ? commands.permission : commands.continued, timeout: permission ? PERMISSION_TIMEOUT_SECONDS : CONTINUED_TIMEOUT_SECONDS }] };
  }
  /** The parsed file ({} when it does not exist yet), or a reason it cannot be edited. */
  private load(path: string): { text: string | undefined; root: Json } {
    let text: string | undefined;
    try {
      const stat = lstatSync(path);
      if (stat.isDirectory()) throw new Fault("APPROVAL_FILE_UNREADABLE", "The settings path is a folder.", 409);
      const real = realpathSync(path), size = lstatSync(real).size;
      if (size > MAX_FILE_BYTES) throw new Fault("APPROVAL_FILE_UNREADABLE", "The settings file is larger than 2 MB.", 409);
      text = readFileSync(real, "utf8");
    } catch (error) {
      if (error instanceof Fault) throw error;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { text: undefined, root: {} };
      throw new Fault("APPROVAL_FILE_UNREADABLE", `The settings file cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"}).`, 409);
    }
    if (!text.trim()) return { text, root: {} };
    let root: unknown;
    try { root = JSON.parse(text); } catch { throw new Fault("APPROVAL_FILE_UNREADABLE", "The file is not valid JSON, so Keyln left it alone.", 409); }
    if (!isObject(root)) throw new Fault("APPROVAL_FILE_UNREADABLE", "The file is not a JSON object, so Keyln left it alone.", 409);
    if (root.hooks !== undefined && !isObject(root.hooks)) throw new Fault("APPROVAL_FILE_UNREADABLE", "“hooks” in this file is not an object, so Keyln left it alone.", 409);
    const hooks = (root.hooks ?? {}) as Json;
    for (const event of EVENTS) if (hooks[event] !== undefined && !Array.isArray(hooks[event])) throw new Fault("APPROVAL_FILE_UNREADABLE", `“${event}” in this file is not a list, so Keyln left it alone.`, 409);
    return { text, root };
  }
  private groupHooks(group: unknown): unknown[] | undefined { return isObject(group) && Array.isArray(group.hooks) ? group.hooks : undefined; }
  private hasOurs(tool: ApprovalTool, groups: unknown[]): boolean { return groups.some(group => this.groupHooks(group)?.some(hook => this.ours(tool, hook))); }
  private complete(tool: ApprovalTool, root: Json): boolean {
    const hooks = (root.hooks ?? {}) as Json;
    return EVENTS.every(event => {
      const groups = hooks[event] as unknown[] | undefined, want = JSON.stringify(this.desired(tool, event));
      return !!groups && groups.some(group => JSON.stringify(group) === want);
    });
  }
  /** T130: some Keyln entry that is not the current command for its event (an install from before the reminders, or before question notices). */
  private stale(tool: ApprovalTool, hooks: Json): boolean {
    const commands = hookCommands(tool, this.socketPath);
    return EVENTS.some(event => {
      const current = event === "PermissionRequest" ? commands.permission : commands.continued;
      return ((hooks[event] as unknown[] | undefined) ?? []).some(group => this.groupHooks(group)?.some(hook => this.ours(tool, hook) && (hook as Json).command !== current));
    });
  }
  inspect(tool: ApprovalTool): HookRow {
    const path = this.path(tool), row = { tool, name: NAMES[tool], path };
    const trust = tool === "codex" ? "Trust the Keyln hook once in Codex /hooks." : undefined;
    try {
      const { root } = this.load(path), hooks = (root.hooks ?? {}) as Json;
      if (this.complete(tool, root)) return { ...row, status: "installed", ...(trust ? { note: trust } : {}) };
      const partial = EVENTS.some(event => this.hasOurs(tool, (hooks[event] as unknown[] | undefined) ?? []));
      const outdated = this.stale(tool, hooks);
      const note = [outdated ? "Out of date. Install updates it." : partial ? "Partly installed. Install repairs it." : "", outdated && tool === "codex" ? "Then re-trust the Keyln hooks in Codex /hooks." : trust ?? ""].filter(Boolean).join(" ");
      return { ...row, status: "not-installed", ...(note ? { note } : {}), ...(outdated ? { outdated: true } : {}) };
    } catch (error) {
      if (!(error instanceof Fault)) throw error;
      return { ...row, status: "unreadable", reason: error.message };
    }
  }
  state(): HookRow[] { return APPROVAL_TOOLS.map(tool => this.inspect(tool)); }

  install(tool: ApprovalTool): HookChange {
    const path = this.path(tool), { text, root } = this.load(path);
    const hooks: Json = { ...((root.hooks ?? {}) as Json) };
    let moved = false;
    for (const event of EVENTS) {
      const groups = [...((hooks[event] as unknown[] | undefined) ?? [])], want = this.desired(tool, event), wantText = JSON.stringify(want);
      const exact = groups.filter(group => JSON.stringify(group) === wantText);
      // Already exactly ours, once and nothing else of ours anywhere in the event: leave it where it is (Codex trusts hooks by position).
      const rest = groups.filter(group => JSON.stringify(group) !== wantText);
      if (exact.length === 1 && !this.hasOurs(tool, rest)) continue;
      const { kept, firstRemoved } = this.strip(tool, groups);
      if (firstRemoved !== undefined && kept.length > firstRemoved) moved = true;
      hooks[event] = [...kept, want];
    }
    if (JSON.stringify(hooks) === JSON.stringify(root.hooks ?? {}) && root.hooks !== undefined) return { changed: false };
    this.write(path, text, { ...root, hooks });
    return { changed: true, ...(moved && tool === "codex" ? { warning: "Entries that came after the old Keyln entries moved up. Re-trust them in Codex /hooks if Codex asks." } : {}) };
  }

  remove(tool: ApprovalTool): HookChange {
    const path = this.path(tool), { text, root } = this.load(path);
    if (root.hooks === undefined) return { changed: false };
    const hooks: Json = { ...(root.hooks as Json) };
    let changed = false, shifted = false;
    for (const event of EVENTS) {
      const groups = hooks[event] as unknown[] | undefined;
      if (!groups || !this.hasOurs(tool, groups)) continue;
      const { kept, firstRemoved } = this.strip(tool, groups);
      changed = true;
      if (firstRemoved !== undefined && kept.length > firstRemoved) shifted = true;
      if (kept.length) hooks[event] = kept; else delete hooks[event];
    }
    if (!changed) return { changed: false };
    const next: Json = { ...root };
    if (Object.keys(hooks).length) next.hooks = hooks; else delete next.hooks;
    this.write(path, text, next);
    return { changed: true, ...(shifted && tool === "codex" ? { warning: "Other hooks came after Keyln's. Codex may ask you to trust them again in /hooks." } : {}) };
  }

  /** The groups without our hooks (a group left with no hooks goes), and the index in the result where the first removed entry used to be. */
  private strip(tool: ApprovalTool, groups: unknown[]): { kept: unknown[]; firstRemoved: number | undefined } {
    const kept: unknown[] = []; let firstRemoved: number | undefined;
    for (const group of groups) {
      const list = this.groupHooks(group);
      if (!list || !list.some(hook => this.ours(tool, hook))) { kept.push(group); continue; }
      if (firstRemoved === undefined) firstRemoved = kept.length;
      const rest = list.filter(hook => !this.ours(tool, hook));
      if (rest.length) kept.push({ ...(group as Json), hooks: rest });
    }
    return { kept, firstRemoved };
  }

  private write(path: string, previous: string | undefined, next: Json): void {
    // A settings file that is a link (a dotfiles manager) is edited where it really lives.
    const real = existsSync(path) ? realpathSync(path) : path;
    mkdirSync(dirname(real), { recursive: true });
    if (previous !== undefined) atomicBytes(`${real}.keyln.bak`, Buffer.from(previous));
    atomicBytes(real, Buffer.from(JSON.stringify(next, null, 2) + "\n"));
  }
}
