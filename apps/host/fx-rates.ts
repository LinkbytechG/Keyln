import { FX_CODES, isFxCode, isFxDate, type FxCode, type FxQuoteRate, type FxSnapshot, type FxWant } from "../../packages/contracts/fx-rates.js";

// T128 (ADR-112), T129 (ADR-113): exchange rates for the FX widget. The Host asks Frankfurter v2 (reference rates blended from several central banks, no key)
// for rates, and only while some layout holds an FX widget. The page never contacts the service (its CSP is connect-src 'self'). Only currency codes
// leave this Mac; nothing the service sends is forwarded as text.
export const FX_ORIGIN = "https://api.frankfurter.dev";
export const FX_LIMITS = { requestMs: 15_000, bytes: 262_144, attempts: 3, backoffMs: [1_000, 4_000] as readonly number[], lookbackDays: 10, maxDates: 40 } as const;
// Data age is measured from the newest data date at 00:00 UTC; a long holiday weekend (Easter) needs almost 6 days.
export const FX_REFRESH_MS = 3_600_000, FX_RETRY_MS = 300_000, FX_STALE_AFTER_MS = 2 * 3_600_000, FX_STALE_DATA_MS = 6 * 86_400_000, FX_TICK_MS = 30_000;

export interface ParsedQuote { rate: number; previous: number | null; date: string; previousDate: string | null }
/** `date` is the newest date of any quote. A requested currency the service had no rate for in the window is not in `rates`. */
export interface ParsedRates { date: string; rates: Map<FxCode, ParsedQuote> }
export const fail = () => new Error("Unexpected exchange-rate data.");
export const plain = (value: unknown): Record<string, unknown> => { if (!value || typeof value !== "object" || Array.isArray(value)) throw fail(); return value as Record<string, unknown>; };
const ROW_KEYS = ["base", "date", "quote", "rate"];
/** T131 (ADR-115): one row of a v2 answer, strictly: exactly the four keys, a real date, a known quote code and a finite positive rate. Shared with the history reader. */
export function readRow(raw: unknown): { base: unknown; date: string; quote: FxCode; rate: number } {
  const row = plain(raw), keys = Object.keys(row);
  if (keys.length !== ROW_KEYS.length || !ROW_KEYS.every(key => keys.includes(key))) throw fail();
  const { date, quote, rate } = row;
  if (!isFxDate(date) || !isFxCode(quote)) throw fail();
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0 || rate > 1e9) throw fail();
  return { base: row.base, date, quote, rate };
}
export const fxUrl = (base: FxCode, symbols: readonly FxCode[], now: number): string =>
  `${FX_ORIGIN}/v2/rates?base=${base}&quotes=${symbols.join(",")}&from=${day(now - FX_LIMITS.lookbackDays * 86_400_000)}`;
/**
 * Strict reading of a Frankfurter v2 answer: a flat array of {date, base, quote, rate}. Each quote has its own latest row (the current rate) and the row
 * before it (the previous rate), because the service blends several central banks and their dates differ. Anything unusual rejects the whole answer.
 */
export function parseRates(value: unknown, base: FxCode, symbols: readonly FxCode[]): ParsedRates {
  if (!Array.isArray(value) || !value.length || value.length > FX_LIMITS.maxDates * symbols.length) throw fail();
  const byQuote = new Map<FxCode, Map<string, number>>();
  for (const raw of value) {
    const { base: rowBase, date, quote, rate } = readRow(raw);
    if (rowBase !== base || !symbols.includes(quote)) throw fail();
    const dates = byQuote.get(quote) ?? new Map<string, number>(); byQuote.set(quote, dates);
    if (dates.has(date)) throw fail();
    dates.set(date, rate);
  }
  const rates = new Map<FxCode, ParsedQuote>();
  let newest = "";
  for (const code of symbols) {
    const dates = byQuote.get(code); if (!dates) continue;
    const sorted = [...dates].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0), last = sorted.at(-1)!, before = sorted.length > 1 ? sorted.at(-2)! : undefined;
    rates.set(code, { rate: last[1], previous: before?.[1] ?? null, date: last[0], previousDate: before?.[0] ?? null });
    if (last[0] > newest) newest = last[0];
  }
  if (!rates.size) throw fail();
  return { date: newest, rates };
}
export async function readBody(response: Response, limit: number): Promise<string> {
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
export const day = (time: number) => new Date(time).toISOString().slice(0, 10);

// `asked` is what the answer was requested for, so a currency the service has no rate for is not asked again at every tick.
interface Good { date: string; rates: Map<FxCode, ParsedQuote>; asked: ReadonlySet<FxCode>; at: number }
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
      const missing = want.quotes.some(code => !entry.good?.asked.has(code));
      if (now >= entry.next || (missing && !entry.failed)) {
        entry.busy = true;
        const job = this.fetchBase(want.base, want.quotes, entry).finally(() => { entry.busy = false; this.work.delete(job); });
        this.work.add(job);
      }
    }
  }
  private async fetchBase(base: FxCode, symbols: FxCode[], entry: Entry) {
    const started = this.now(), url = fxUrl(base, symbols, started);
    let parsed: ParsedRates | undefined, attempts = 0;
    for (; attempts < FX_LIMITS.attempts && !parsed; attempts++) {
      try {
        if (attempts) await this.sleep(FX_LIMITS.backoffMs[Math.min(attempts - 1, FX_LIMITS.backoffMs.length - 1)]!, this.abort.signal);
        const response = await this.request(url, { method: "GET", redirect: "error", headers: { "User-Agent": "Keyln", Accept: "application/json" },
          signal: AbortSignal.any([AbortSignal.timeout(this.options.limits?.requestMs ?? FX_LIMITS.requestMs), this.abort.signal]) });
        if (!response.ok) { void response.body?.cancel().catch(() => {}); throw fail(); }
        parsed = parseRates(JSON.parse(await readBody(response, this.options.limits?.bytes ?? FX_LIMITS.bytes)), base, symbols);
      } catch { if (this.abort.signal.aborted) return; }
    }
    const finished = this.now();
    entry.attemptedAt = finished;
    if (parsed) { entry.good = { date: parsed.date, rates: parsed.rates, asked: new Set(symbols), at: finished }; entry.failed = false; entry.next = finished + FX_REFRESH_MS; }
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
      const quotes: FxQuoteRate[] = good ? want.quotes.flatMap(code => { const r = good.rates.get(code); return r ? [{ code, rate: r.rate, previous: r.previous, date: r.date, previousDate: r.previousDate }] : []; }) : [];
      let status: FxSnapshot["status"];
      if (!good) status = entry?.failed ? "unavailable" : "loading";
      else if (now - good.at > FX_STALE_AFTER_MS || now - Date.parse(`${good.date}T00:00:00Z`) > FX_STALE_DATA_MS) status = "stale";
      // A currency the last answer was not asked for yet is on its way; one the service had no rate for stays a dash.
      else status = want.quotes.some(code => !good.asked.has(code)) && !entry?.failed ? "loading" : "ready";
      return { base: want.base, status, date: good?.date ?? null, quotes, updatedAt: good?.at ?? null, checkedAt: entry?.attemptedAt ?? null };
    });
  }
  /** Resolves when every fetch that is running has finished (tests and shutdown). */
  async settled() { await Promise.allSettled([...this.work]); }
  async stop() {
    clearInterval(this.timer); this.timer = undefined; this.abort.abort();
    await Promise.allSettled([...this.work]);
  }
}
