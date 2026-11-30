// T128 (ADR-112): the exchange-rate widget. The per-widget choice (a base and 1-6 quote currencies) is saved in the layout; the rates themselves are
// runtime data fed by the Host and never stored in a layout (like subscription quota).
export const FX_CURRENCIES = [
  { code: "AUD", name: "Australian dollar" }, { code: "BRL", name: "Brazilian real" }, { code: "CAD", name: "Canadian dollar" },
  { code: "CHF", name: "Swiss franc" }, { code: "CNY", name: "Chinese yuan" }, { code: "CZK", name: "Czech koruna" },
  { code: "DKK", name: "Danish krone" }, { code: "EUR", name: "Euro" }, { code: "GBP", name: "British pound" },
  { code: "HKD", name: "Hong Kong dollar" }, { code: "HUF", name: "Hungarian forint" }, { code: "IDR", name: "Indonesian rupiah" },
  { code: "ILS", name: "Israeli shekel" }, { code: "INR", name: "Indian rupee" }, { code: "ISK", name: "Icelandic króna" },
  { code: "JPY", name: "Japanese yen" }, { code: "KRW", name: "South Korean won" }, { code: "MXN", name: "Mexican peso" },
  { code: "MYR", name: "Malaysian ringgit" }, { code: "NOK", name: "Norwegian krone" }, { code: "NZD", name: "New Zealand dollar" },
  { code: "PHP", name: "Philippine peso" }, { code: "PLN", name: "Polish zloty" }, { code: "RON", name: "Romanian leu" },
  { code: "SEK", name: "Swedish krona" }, { code: "SGD", name: "Singapore dollar" }, { code: "THB", name: "Thai baht" },
  { code: "TRY", name: "Turkish lira" }, { code: "USD", name: "US dollar" }, { code: "ZAR", name: "South African rand" },
] as const;
export type FxCode = typeof FX_CURRENCIES[number]["code"];
export const FX_CODES: readonly FxCode[] = FX_CURRENCIES.map(currency => currency.code);
export const FX_MAX_QUOTES = 6;
export const FX_DEFAULT_BASE: FxCode = "USD";
export const FX_DEFAULT_QUOTES: readonly FxCode[] = ["CNY", "HKD", "JPY", "EUR"];
export const fxKinds = ["fx-rates"] as const;
export const isFxCode = (value: unknown): value is FxCode => typeof value === "string" && (FX_CODES as readonly string[]).includes(value);
export const fxName = (code: string): string => FX_CURRENCIES.find(currency => currency.code === code)?.name ?? code;

/** The per-widget choice. Strict: known codes only, 1-6 distinct quotes, none equal to the base. Throws a plain Error (the layout parser turns it into a Fault). */
export function parseFxSettings(base: unknown, quotes: unknown): { base: FxCode; quotes: FxCode[] } {
  if (!isFxCode(base)) throw new Error("Choose a base currency from the list.");
  if (!Array.isArray(quotes) || quotes.length < 1 || quotes.length > FX_MAX_QUOTES) throw new Error(`Choose 1–${FX_MAX_QUOTES} currencies to show.`);
  if (!quotes.every(isFxCode)) throw new Error("Choose currencies from the list.");
  if (new Set(quotes).size !== quotes.length) throw new Error("Each currency can be shown once.");
  if (quotes.includes(base)) throw new Error("The base currency cannot also be shown as a rate.");
  return { base, quotes: [...quotes] as FxCode[] };
}
/** What the Host watches: one base and every quote any placed widget asks for under it. */
export interface FxWant { base: FxCode; quotes: FxCode[] }

export type FxStatus = "loading" | "ready" | "stale" | "unavailable";
export interface FxQuoteRate { code: FxCode; rate: number; previous: number | null }
/** One base as the page receives it: only what the widgets draw. `date` is the ECB data date; `previousDate` the working day before it. */
export interface FxSnapshot {
  base: FxCode; status: FxStatus; date: string | null; previousDate: string | null; quotes: FxQuoteRate[];
  updatedAt: number | null; checkedAt: number | null;
}
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid exchange-rate data.");
  return value as Record<string, unknown>;
};
export const isFxDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
};
const stamp = (value: unknown): number | null => {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 8.64e15) throw new Error("Invalid exchange-rate time.");
  return value;
};
const positive = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 1e9) throw new Error("Invalid exchange rate.");
  return value;
};
export function parseFxSnapshot(value: unknown): FxSnapshot {
  const s = object(value);
  if (!isFxCode(s.base)) throw new Error("Invalid base currency.");
  if (!["loading", "ready", "stale", "unavailable"].includes(s.status as string)) throw new Error("Invalid exchange-rate status.");
  if (s.date !== null && !isFxDate(s.date)) throw new Error("Invalid rate date.");
  if (s.previousDate !== null && !isFxDate(s.previousDate)) throw new Error("Invalid previous rate date.");
  if (!Array.isArray(s.quotes) || s.quotes.length > FX_CODES.length - 1) throw new Error("Invalid exchange-rate list.");
  const seen = new Set<string>();
  const quotes = s.quotes.map((raw): FxQuoteRate => {
    const q = object(raw);
    if (!isFxCode(q.code) || q.code === s.base || seen.has(q.code)) throw new Error("Invalid quote currency.");
    seen.add(q.code);
    return { code: q.code, rate: positive(q.rate), previous: q.previous === null ? null : positive(q.previous) };
  });
  const updatedAt = stamp(s.updatedAt), checkedAt = stamp(s.checkedAt);
  if (quotes.length && (s.date === null || updatedAt === null)) throw new Error("Missing rate date.");
  return { base: s.base, status: s.status as FxStatus, date: s.date as string | null, previousDate: s.previousDate as string | null, quotes, updatedAt, checkedAt };
}
export function parseFxReply(value: unknown): FxSnapshot[] {
  const rows = object(value).rates;
  if (!Array.isArray(rows) || rows.length > FX_CODES.length) throw new Error("Invalid exchange-rate reply.");
  const result = rows.map(parseFxSnapshot);
  if (new Set(result.map(row => row.base)).size !== result.length) throw new Error("Duplicate base currency.");
  return result;
}
