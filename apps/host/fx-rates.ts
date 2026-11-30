import { FX_CODES, isFxCode, isFxDate, type FxCode, type FxQuoteRate, type FxSnapshot, type FxWant } from "../../packages/contracts/fx-rates.js";

// T128 (ADR-112): exchange rates for the FX widget. The Host asks Frankfurter (ECB reference rates, no key) for rates, and only while some layout holds an FX widget.
// The page never contacts the service (its CSP is connect-src 'self'). Only currency codes leave this Mac; nothing the service sends is forwarded as text.
export const FX_ORIGIN = "https://api.frankfurter.dev";
export const FX_LIMITS = { requestMs: 15_000, bytes: 262_144, attempts: 3, backoffMs: [1_000, 4_000] as readonly number[], lookbackDays: 10, maxDates: 40 } as const;
// Data age is measured from the ECB date at 00:00 UTC; Easter (Thursday's rates until Tuesday ~16:00 CET) needs almost 6 days.
export const FX_REFRESH_MS = 3_600_000, FX_RETRY_MS = 300_000, FX_STALE_AFTER_MS = 2 * 3_600_000, FX_STALE_DATA_MS = 6 * 86_400_000, FX_TICK_MS = 30_000;

export interface ParsedRange { date: string; previousDate: string | null; rates: Map<FxCode, { rate: number; previous: number | null }> }
const fail = () => new Error("Unexpected exchange-rate data.");
const plain = (value: unknown): Record<string, unknown> => { if (!value || typeof value !== "object" || Array.isArray(value)) throw fail(); return value as Record<string, unknown>; };
/** Strict reading of a Frankfurter range answer. The last date is the current rate, the date before it the previous working day. Anything unusual rejects the whole answer. */
export function parseRange(value: unknown, base: FxCode, symbols: readonly FxCode[]): ParsedRange {
  const root = plain(value);
  if (root.base !== base) throw fail();
  const table = plain(root.rates), dates = Object.keys(table);
  if (!dates.length || dates.length > FX_LIMITS.maxDates || !dates.every(isFxDate)) throw fail();
  dates.sort();
  const row = (date: string) => {
    const found = plain(table[date]);
    for (const key of Object.keys(found)) if (!isFxCode(key) || !symbols.includes(key)) throw fail();
    for (const key of Object.keys(found)) { const n = found[key]; if (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n > 1e9) throw fail(); }
    return found as Record<string, number>;
  };
  const rows = dates.map(row), last = rows.at(-1)!, before = rows.length > 1 ? rows.at(-2)! : undefined;
  const rates = new Map<FxCode, { rate: number; previous: number | null }>();
  for (const code of symbols) {
    if (last[code] === undefined) throw fail();
    rates.set(code, { rate: last[code]!, previous: before?.[code] ?? null });
  }
  return { date: dates.at(-1)!, previousDate: before ? dates.at(-2)! : null, rates };
}
async function readBody(response: Response, limit: number): Promise<string> {
  if (Number(response.headers.get("content-length") ?? 0) > limit) throw fail();
  const reader = response.body?.getReader(); if (!reader) throw fail();
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read(); if (chunk.done) break;
      size += chunk.value.length; if (size > limit) throw fail();
      chunks.push(chunk.value);
    }
  } finally { void reader.cancel().catch(() => {}); }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}
const day = (time: number) => new Date(time).toISOString().slice(0, 10);

interface Good { date: string; previousDate: string | null; rates: Map<FxCode, { rate: number; previous: number | null }>; at: number }
interface Entry { good?: Good; attemptedAt?: number; failed: boolean; next: number; busy: boolean }
export interface FxOptions {
  /** What the layouts ask for right now. Empty means no network at all. */
  wanted: () => FxWant[];
  request?: typeof fetch; now?: () => number;
  /** One line per fetch outcome. */
  log?: (line: string) => void;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  tickMs?: number;
  /** Tests shorten these; the defaults are FX_LIMITS. */
  limits?: Partial<{ requestMs: number; bytes: number }>;
}
const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) { reject(new Error("stopped")); return; }
  const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
  const stop = () => { clearTimeout(timer); reject(new Error("stopped")); };
  signal.addEventListener("abort", stop, { once: true });
});

export class FxRates {
  private readonly entries = new Map<FxCode, Entry>();
  private readonly work = new Set<Promise<void>>();
  private readonly abort = new AbortController();
  private readonly request: typeof fetch; private readonly now: () => number; private readonly sleep: NonNullable<FxOptions["sleep"]>;
  private readonly log: (line: string) => void;
  private timer: ReturnType<typeof setInterval> | undefined;
  constructor(private readonly options: FxOptions) {
    this.request = options.request ?? ((url, init) => fetch(url, init)); this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? wait; this.log = options.log ?? (line => console.log(line));
  }
  /** Starts the hourly check. Nothing is fetched until a layout holds an FX widget. */
  start() {
    if (this.timer || this.abort.signal.aborted) return;
    this.timer = setInterval(() => this.tick(), this.options.tickMs ?? FX_TICK_MS); this.timer.unref();
    this.tick();
  }
  private wants(): FxWant[] {
    const merged = new Map<FxCode, Set<FxCode>>();
    try {
      for (const want of this.options.wanted()) {
        if (!isFxCode(want.base)) continue;
        const set = merged.get(want.base) ?? new Set<FxCode>(); merged.set(want.base, set);
        for (const code of want.quotes) if (isFxCode(code) && code !== want.base) set.add(code);
      }
    } catch { return []; }
    return [...merged].filter(([, set]) => set.size).map(([base, set]) => ({ base, quotes: FX_CODES.filter(code => set.has(code)) }));
  }
  /** Looks at what is wanted and starts a fetch for every base that is due or has a currency it has not fetched yet. Never throws. */
  tick() {
    if (this.abort.signal.aborted) return;
    const now = this.now(), wanted = this.wants(), bases = new Set(wanted.map(want => want.base));
    for (const base of this.entries.keys()) if (!bases.has(base)) this.entries.delete(base);
    for (const want of wanted) {
      const entry = this.entries.get(want.base) ?? { failed: false, next: 0, busy: false }; this.entries.set(want.base, entry);
      if (entry.busy) continue;
      const missing = want.quotes.some(code => !entry.good?.rates.has(code));
      if (now >= entry.next || (missing && !entry.failed)) {
        entry.busy = true;
        const job = this.fetchBase(want.base, want.quotes, entry).finally(() => { entry.busy = false; this.work.delete(job); });
        this.work.add(job);
      }
    }
  }
  private async fetchBase(base: FxCode, symbols: FxCode[], entry: Entry) {
    const started = this.now(), url = `${FX_ORIGIN}/v1/${day(started - FX_LIMITS.lookbackDays * 86_400_000)}..?base=${base}&symbols=${symbols.join(",")}`;
    let parsed: ParsedRange | undefined, attempts = 0;
    for (; attempts < FX_LIMITS.attempts && !parsed; attempts++) {
      try {
        if (attempts) await this.sleep(FX_LIMITS.backoffMs[Math.min(attempts - 1, FX_LIMITS.backoffMs.length - 1)]!, this.abort.signal);
        const response = await this.request(url, { method: "GET", redirect: "error", headers: { "User-Agent": "Keyln", Accept: "application/json" },
          signal: AbortSignal.any([AbortSignal.timeout(this.options.limits?.requestMs ?? FX_LIMITS.requestMs), this.abort.signal]) });
        if (!response.ok) { void response.body?.cancel().catch(() => {}); throw fail(); }
        parsed = parseRange(JSON.parse(await readBody(response, this.options.limits?.bytes ?? FX_LIMITS.bytes)), base, symbols);
      } catch { if (this.abort.signal.aborted) return; }
    }
    const finished = this.now();
    entry.attemptedAt = finished;
    if (parsed) { entry.good = { date: parsed.date, previousDate: parsed.previousDate, rates: parsed.rates, at: finished }; entry.failed = false; entry.next = finished + FX_REFRESH_MS; }
    else { entry.failed = true; entry.next = finished + FX_RETRY_MS; }
    // Currency codes, a count and a duration only; never the answer or the error text.
    this.log(JSON.stringify({ fx: "fetch", base, symbols: symbols.length, ok: !!parsed, attempts: Math.min(attempts, FX_LIMITS.attempts), ms: Math.max(0, finished - started) }));
  }
  /** One snapshot per base that a layout asks for, with the quotes asked for under it. Also nudges a due fetch. */
  read(): FxSnapshot[] {
    this.tick();
    const now = this.now();
    return this.wants().map(want => {
      const entry = this.entries.get(want.base), good = entry?.good;
      const quotes: FxQuoteRate[] = good ? want.quotes.flatMap(code => { const r = good.rates.get(code); return r ? [{ code, rate: r.rate, previous: r.previous }] : []; }) : [];
      let status: FxSnapshot["status"];
      if (!good) status = entry?.failed ? "unavailable" : "loading";
      else if (now - good.at > FX_STALE_AFTER_MS || now - Date.parse(`${good.date}T00:00:00Z`) > FX_STALE_DATA_MS) status = "stale";
      else status = quotes.length < want.quotes.length && !entry?.failed ? "loading" : "ready";
      return { base: want.base, status, date: good?.date ?? null, previousDate: good?.previousDate ?? null, quotes, updatedAt: good?.at ?? null, checkedAt: entry?.attemptedAt ?? null };
    });
  }
  /** Resolves when every fetch that is running has finished (tests and shutdown). */
  async settled() { await Promise.allSettled([...this.work]); }
  async stop() {
    clearInterval(this.timer); this.timer = undefined; this.abort.abort();
    await Promise.allSettled([...this.work]);
  }
}
