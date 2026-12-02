# AI approvals and reminders

Keyln can show Claude Code and Codex permission requests and finished turns on a paired device. Both features use the same hooks, which you install from Mac management (`/admin`).

## Approvals

When Claude Code or Codex asks for permission to run a command or edit a file, a paired device can show the request as a card with **Deny** and **Allow once**. Allow applies to that one request only; Keyln has no "always allow" and never changes what the tool was going to do.

- If no device is connected, nobody answers within two minutes, or anything looks unusual, Keyln gives no answer and the tool asks in its own window or terminal as usual. Keyln only ever allows after an explicit tap on Allow.
- Turn it on from Mac management (`/admin`, section "AI approvals"): **Install** adds Keyln's hooks to `~/.claude/settings.json` (Claude Code) or `~/.codex/hooks.json` (Codex), keeps every other entry as it was, and writes a backup next to the file (`*.keyln.bak`). **Remove** takes only Keyln's entries out again. Keyln never edits `~/.codex/config.toml`.
- Codex asks you to trust a new or changed hook once: after installing, open `/hooks` in Codex and trust the Keyln hook. Removing Keyln's entry can shift the position of hooks listed after it, so Codex may ask to trust those again.
- The hooks talk to the Host through a private Unix socket in the data folder (`approval.sock`, owner only). No extra network port is opened. Requests are held in memory only and are not written to disk; the log records an outcome per request but never the command, path or project.
- If you also use other tools that answer permission requests, the result of several approval hooks answering at once is up to Claude Code or Codex. Using Keyln next to them has not been tested yet.
- When a Codex thread uses automatic review (`approvals_reviewer = "auto_review"`), Keyln stays out of the way and lets Codex review the request as before; it reads that setting from the thread's transcript.

## Reminders

When Claude Code or Codex finishes a turn, a paired device shows a small card at the top of the page with **Cancel** and **Jump**. Jump brings the Mac app the tool runs in (Claude, Codex or ChatGPT, or the terminal or editor of a command line) to the front; Cancel only closes the card. When Claude Code asks you a multiple-choice question, the same card says it is asking; you still answer on the Mac, and the card goes away once you do.

- No card appears while that app is already in front on the Mac. A card disappears after five minutes, when you send the tool a new message, or when it is closed on any device.
- The card uses the same hooks as AI approvals. An install from before reminders shows as out of date in `/admin`; click **Update** (and trust the changed hook again in Codex `/hooks`).
- The card shows the project folder name and the first line of the tool's last reply or question. Reminders are kept in memory only; the log never records that text.
