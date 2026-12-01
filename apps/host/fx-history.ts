import { Fault } from "../../packages/contracts/index.js";
import { FX_HISTORY_DAYS, type FxCode, type FxHistory, type FxHistoryPoint, type FxRange, type FxWant } from "../../packages/contracts/fx-rates.js";
import { FX_ORIGIN, day, fail, readBody, readRow } from "./fx-rates.js";

// T131 (ADR-115): the daily history behind the exchange-rate widget. The page asks its Host for one placed pair and range; the Host asks Frankfurter v2 and keeps the answer.
// Only a pair that some saved widget shows is answered, so the Host is never an open proxy. Only two currency codes and a start date leave this Mac.
export const FX_HISTORY_LIMITS = { requestMs: 15_000, bytes: 524_288, keepMs: 6 * 3_600_000, failMs: 60_000, entries: 32, slack: 16 } as const;
const DAY = 86_400_000;
export const fxHistoryUrl = (base: FxCode, quote: FxCode, range: FxRange, now: number): string =>
  `${FX_ORIGIN}/v2/rates?base=${base}&quotes=${quote}&from=${day(now - FX_HISTORY_DAYS[range] * DAY)}`;
// Monday-first week number in UTC (1970-01-01 was a Thursday); the last point of each week is the one a weekly series keeps.
const weekOf = (date: string): number => Math.floor((Date.parse(`${date}T00:00:00Z`) / DAY + 3) / 7);
export function weekly(points: readonly FxHistoryPoint[]): FxHistoryPoint[] {
  const kept: FxHistoryPoint[] = [];
  for (const point of points) { if (kept.length && weekOf(kept.at(-1)!.date) === weekOf(point.date)) kept[kept.length - 1] = point; else kept.push(point); }
  return kept;
}
/** Strict reading of a v2 answer for one pair: a non-empty array of at most days + 16 rows, all for this base and quote, no date twice. Anything unusual rejects it. */
export function parseHistoryRows(value: unknown, base: FxCode, quote: FxCode, range: FxRange): FxHistoryPoint[] {
  if (!Array.isArray(value) || !value.length || value.length > FX_HISTORY_DAYS[range] + FX_HISTORY_LIMITS.slack) throw fail();
  const seen = new Set<string>(), points: FxHistoryPoint[] = [];
  for (const raw of value) {
    const row = readRow(raw);
    if (row.base !== base || row.quote !== quote || seen.has(row.date)) throw fail();
    seen.add(row.date); points.push({ date: row.date, rate: row.rate });
  }
  points.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  return range === "5Y" ? weekly(points) : points;
}

export interface FxHistoryOptions {
  /** What the saved layouts show right now (the same list the rates use). */
  wanted: () => FxWant[];
  request?: typeof fetch; now?: () => number;
  /** One line per network fetch. */
  log?: (line: string) => void;
  /** Tests shorten these; the defaults are FX_HISTORY_LIMITS. */
  limits?: Partial<{ requestMs: number; bytes: number }>;
}
export class FxHistoryCache {
  private readonly good = new Map<string, { history: FxHistory; at: number }>();
  private readonly pending = new Map<string, Promise<FxHistory>>();
  private readonly failed = new Map<string, number>();
  private readonly abort = new AbortController();
  private readonly request: typeof fetch; private readonly now: () => number; private readonly log: (line: string) => void;
  constructor(private readonly options: FxHistoryOptions) {
    this.request = options.request ?? ((url, init) => fetch(url, init)); this.now = options.now ?? Date.now; this.log = options.log ?? (line => console.log(line));
  }
  private placed(base: FxCode, quote: FxCode): boolean {
    try { return this.options.wanted().some(want => want.base === base && want.quotes.includes(quote)); } catch { return false; }
  }
  /** A cached answer (six hours), or one shared fetch. A pair no saved widget shows is refused before anything is asked. */
  async get(base: FxCode, quote: FxCode, range: FxRange): Promise<FxHistory> {
    if (!this.placed(base, quote)) throw new Fault("FX_PAIR_NOT_PLACED", "Add this currency to an exchange-rate widget first.", 409);
    const key = `${base}/${quote}/${range}`, now = this.now(), hit = this.good.get(key);
    if (hit && now - hit.at < FX_HISTORY_LIMITS.keepMs) { this.good.delete(key); this.good.set(key, hit); return hit.history; }
    const running = this.pending.get(key); if (running) return running;
    const failedAt = this.failed.get(key);
    if (this.abort.signal.aborted || (failedAt !== undefined && now - failedAt < FX_HISTORY_LIMITS.failMs)) throw this.unavailable();
    const job = this.fetchOne(key, base, quote, range).finally(() => this.pending.delete(key));
    this.pending.set(key, job);
    return job;
  }
  private unavailable() { return new Fault("FX_HISTORY_UNAVAILABLE", "Your Mac could not reach the rate service.", 503); }
  private async fetchOne(key: string, base: FxCode, quote: FxCode, range: FxRange): Promise<FxHistory> {
    const started = this.now(); let points: FxHistoryPoint[] | undefined;
    try {
      const response = await this.request(fxHistoryUrl(base, quote, range, started), { method: "GET", redirect: "error", headers: { "User-Agent": "Keyln", Accept: "application/json" },
        signal: AbortSignal.any([AbortSignal.timeout(this.options.limits?.requestMs ?? FX_HISTORY_LIMITS.requestMs), this.abort.signal]) });
      if (!response.ok) { void response.body?.cancel().catch(() => {}); throw fail(); }
      points = parseHistoryRows(JSON.parse(await readBody(response, this.options.limits?.bytes ?? FX_HISTORY_LIMITS.bytes)), base, quote, range);
    } catch { points = undefined; }
    const finished = this.now();
    // Codes, a count and a duration only; never the answer or the error text.
    this.log(JSON.stringify({ fx: "history", base, quote, range, ok: !!points, points: points?.length ?? 0, ms: Math.max(0, finished - started) }));
    if (!points) {
      this.failed.set(key, finished);
      for (const [other, at] of this.failed) if (finished - at >= FX_HISTORY_LIMITS.failMs) this.failed.delete(other);
      throw this.unavailable();
    }
    const history: FxHistory = { base, quote, range, points, fetchedAt: finished };
    this.failed.delete(key); this.good.delete(key); this.good.set(key, { history, at: finished });
    while (this.good.size > FX_HISTORY_LIMITS.entries) this.good.delete(this.good.keys().next().value!);
    return history;
  }
  async stop() { this.abort.abort(); await Promise.allSettled([...this.pending.values()]); }
}
