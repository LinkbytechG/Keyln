// T128 (ADR-112), T129 (ADR-113): the exchange-rate widget. The per-widget choice (a base and 1-6 quote currencies) is saved in the layout; the rates themselves are
// runtime data fed by the Host and never stored in a layout (like subscription quota). The currency list is the 161 national currencies the rate service
// offers on 2026-11-30, baked in: it is never fetched at runtime and holds no crypto.
export const FX_CURRENCIES = [
  { code: "AED", name: "United Arab Emirates dirham" }, { code: "AFN", name: "Afghan afghani" }, { code: "ALL", name: "Albanian lek" },
  { code: "AMD", name: "Armenian dram" }, { code: "ANG", name: "Netherlands Antillean guilder" }, { code: "AOA", name: "Angolan kwanza" },
  { code: "ARS", name: "Argentine peso" }, { code: "AUD", name: "Australian dollar" }, { code: "AWG", name: "Aruban florin" },
  { code: "AZN", name: "Azerbaijani manat" }, { code: "BAM", name: "Bosnia and Herzegovina convertible mark" }, { code: "BBD", name: "Barbadian dollar" },
  { code: "BDT", name: "Bangladeshi taka" }, { code: "BHD", name: "Bahraini dinar" }, { code: "BIF", name: "Burundian franc" },
  { code: "BMD", name: "Bermudian dollar" }, { code: "BND", name: "Brunei dollar" }, { code: "BOB", name: "Bolivian boliviano" },
  { code: "BRL", name: "Brazilian real" }, { code: "BSD", name: "Bahamian dollar" }, { code: "BTN", name: "Bhutanese ngultrum" },
  { code: "BWP", name: "Botswana pula" }, { code: "BYN", name: "Belarusian ruble" }, { code: "BZD", name: "Belize dollar" },
  { code: "CAD", name: "Canadian dollar" }, { code: "CDF", name: "Congolese franc" }, { code: "CHF", name: "Swiss franc" },
  { code: "CLP", name: "Chilean peso" }, { code: "CMD", name: "COMESA dollar" }, { code: "CNH", name: "Chinese yuan (offshore)" },
  { code: "CNY", name: "Chinese yuan" }, { code: "COP", name: "Colombian peso" }, { code: "CRC", name: "Costa Rican colón" },
  { code: "CUP", name: "Cuban peso" }, { code: "CVE", name: "Cape Verdean escudo" }, { code: "CZK", name: "Czech koruna" },
  { code: "DJF", name: "Djiboutian franc" }, { code: "DKK", name: "Danish krone" }, { code: "DOP", name: "Dominican peso" },
  { code: "DZD", name: "Algerian dinar" }, { code: "EGP", name: "Egyptian pound" }, { code: "ERN", name: "Eritrean nakfa" },
  { code: "ETB", name: "Ethiopian birr" }, { code: "EUR", name: "Euro" }, { code: "FJD", name: "Fijian dollar" },
  { code: "FKP", name: "Falkland Islands pound" }, { code: "GBP", name: "British pound" }, { code: "GEL", name: "Georgian lari" },
  { code: "GGP", name: "Guernsey pound" }, { code: "GHS", name: "Ghanaian cedi" }, { code: "GIP", name: "Gibraltar pound" },
  { code: "GMD", name: "Gambian dalasi" }, { code: "GNF", name: "Guinean franc" }, { code: "GTQ", name: "Guatemalan quetzal" },
  { code: "GYD", name: "Guyanese dollar" }, { code: "HKD", name: "Hong Kong dollar" }, { code: "HNL", name: "Honduran lempira" },
  { code: "HTG", name: "Haitian gourde" }, { code: "HUF", name: "Hungarian forint" }, { code: "IDR", name: "Indonesian rupiah" },
  { code: "ILS", name: "Israeli shekel" }, { code: "IMP", name: "Isle of Man pound" }, { code: "INR", name: "Indian rupee" },
  { code: "IQD", name: "Iraqi dinar" }, { code: "IRR", name: "Iranian rial" }, { code: "ISK", name: "Icelandic króna" },
  { code: "JEP", name: "Jersey pound" }, { code: "JMD", name: "Jamaican dollar" }, { code: "JOD", name: "Jordanian dinar" },
  { code: "JPY", name: "Japanese yen" }, { code: "KES", name: "Kenyan shilling" }, { code: "KGS", name: "Kyrgyzstani som" },
  { code: "KHR", name: "Cambodian riel" }, { code: "KMF", name: "Comorian franc" }, { code: "KPW", name: "North Korean won" },
  { code: "KRW", name: "South Korean won" }, { code: "KWD", name: "Kuwaiti dinar" }, { code: "KYD", name: "Cayman Islands dollar" },
  { code: "KZT", name: "Kazakhstani tenge" }, { code: "LAK", name: "Lao kip" }, { code: "LBP", name: "Lebanese pound" },
  { code: "LKR", name: "Sri Lankan rupee" }, { code: "LRD", name: "Liberian dollar" }, { code: "LSL", name: "Lesotho loti" },
  { code: "LYD", name: "Libyan dinar" }, { code: "MAD", name: "Moroccan dirham" }, { code: "MDL", name: "Moldovan leu" },
  { code: "MGA", name: "Malagasy ariary" }, { code: "MKD", name: "Macedonian denar" }, { code: "MMK", name: "Myanmar kyat" },
  { code: "MNT", name: "Mongolian tögrög" }, { code: "MOP", name: "Macanese pataca" }, { code: "MRU", name: "Mauritanian ouguiya" },
  { code: "MUR", name: "Mauritian rupee" }, { code: "MVR", name: "Maldivian rufiyaa" }, { code: "MWK", name: "Malawian kwacha" },
  { code: "MXN", name: "Mexican peso" }, { code: "MYR", name: "Malaysian ringgit" }, { code: "MZN", name: "Mozambican metical" },
  { code: "NAD", name: "Namibian dollar" }, { code: "NGN", name: "Nigerian naira" }, { code: "NIO", name: "Nicaraguan córdoba" },
  { code: "NOK", name: "Norwegian krone" }, { code: "NPR", name: "Nepalese rupee" }, { code: "NZD", name: "New Zealand dollar" },
  { code: "OMR", name: "Omani rial" }, { code: "PAB", name: "Panamanian balboa" }, { code: "PEN", name: "Peruvian sol" },
  { code: "PGK", name: "Papua New Guinean kina" }, { code: "PHP", name: "Philippine peso" }, { code: "PKR", name: "Pakistani rupee" },
  { code: "PLN", name: "Polish zloty" }, { code: "PYG", name: "Paraguayan guaraní" }, { code: "QAR", name: "Qatari riyal" },
  { code: "RON", name: "Romanian leu" }, { code: "RSD", name: "Serbian dinar" }, { code: "RUB", name: "Russian ruble" },
  { code: "RWF", name: "Rwandan franc" }, { code: "SAR", name: "Saudi riyal" }, { code: "SBD", name: "Solomon Islands dollar" },
  { code: "SCR", name: "Seychellois rupee" }, { code: "SDG", name: "Sudanese pound" }, { code: "SEK", name: "Swedish krona" },
  { code: "SGD", name: "Singapore dollar" }, { code: "SHP", name: "Saint Helena pound" }, { code: "SLE", name: "Sierra Leonean leone" },
  { code: "SOS", name: "Somali shilling" }, { code: "SRD", name: "Surinamese dollar" }, { code: "SSP", name: "South Sudanese pound" },
  { code: "STN", name: "São Tomé and Príncipe dobra" }, { code: "SVC", name: "Salvadoran colón" }, { code: "SYP", name: "Syrian pound" },
  { code: "SZL", name: "Swazi lilangeni" }, { code: "THB", name: "Thai baht" }, { code: "TJS", name: "Tajikistani somoni" },
  { code: "TMT", name: "Turkmenistani manat" }, { code: "TND", name: "Tunisian dinar" }, { code: "TOP", name: "Tongan pa'anga" },
  { code: "TRY", name: "Turkish lira" }, { code: "TTD", name: "Trinidad and Tobago dollar" }, { code: "TWD", name: "New Taiwan dollar" },
  { code: "TZS", name: "Tanzanian shilling" }, { code: "UAH", name: "Ukrainian hryvnia" }, { code: "UGX", name: "Ugandan shilling" },
  { code: "USD", name: "US dollar" }, { code: "UYU", name: "Uruguayan peso" }, { code: "UZS", name: "Uzbekistani som" },
  { code: "VES", name: "Venezuelan bolívar" }, { code: "VND", name: "Vietnamese dong" }, { code: "VUV", name: "Vanuatu vatu" },
  { code: "WST", name: "Samoan tala" }, { code: "XAF", name: "Central African CFA franc" }, { code: "XCD", name: "East Caribbean dollar" },
  { code: "XCG", name: "Caribbean guilder" }, { code: "XDR", name: "Special Drawing Rights" }, { code: "XOF", name: "West African CFA franc" },
  { code: "XPF", name: "CFP franc" }, { code: "YER", name: "Yemeni rial" }, { code: "ZAR", name: "South African rand" },
  { code: "ZMW", name: "Zambian kwacha" }, { code: "ZWG", name: "Zimbabwe Gold" },
] as const;
export type FxCode = typeof FX_CURRENCIES[number]["code"];
export const FX_CODES: readonly FxCode[] = FX_CURRENCIES.map(currency => currency.code);
// T134 (ADR-118): a taller widget has room for more rows, so both forms take up to 16 (Rates was 6, Pairs 8).
export const FX_MAX_QUOTES = 16;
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
// T132 (ADR-116): the "pairs" form lists independent pairs, each with its own base (1 USD = … CNY, 1 MOP = … CNY). Up to eight; the "rates" form keeps one base and six quotes.
export const FX_MAX_PAIRS = 16;
// T134 (ADR-118, revised): the widget's height counts exchange-rate rows (`lines`), not key rows: it is exactly its title, that many rows and its footer, so a drag
// adds or removes one rate. The u values match the CSS at the 240u width (1u = 1px there): padding, title and footer, then one row.
export const FX_MAX_LINES = 16;
const FX_GEOMETRY = { rates: { overhead: 82, row: 32 }, pairs: { overhead: 80, row: 28 }, compact: { overhead: 45, row: 22 } } as const;
export function fxLineGeometry(form: string, compactSpacing: boolean): { overhead: number; row: number } {
  return form === "pairs" ? (compactSpacing ? FX_GEOMETRY.compact : FX_GEOMETRY.pairs) : FX_GEOMETRY.rates;
}
export const fxHeightU = (form: string, compactSpacing: boolean, lines: number): number => { const g = fxLineGeometry(form, compactSpacing); return g.overhead + lines * g.row; };
// The first T134 build saved a height in whole key rows (`rows`, 3-6). A layout that still has it is read as fitting every currency it lists.
export const FX_LEGACY_MAX_ROWS = 6;
export interface FxPair { base: FxCode; quote: FxCode }
export const FX_DEFAULT_PAIRS: readonly FxPair[] = [{ base: "USD", quote: "CNY" }, { base: "USD", quote: "HKD" }, { base: "EUR", quote: "USD" }];
/** The pairs form's choice. Strict: known codes only, 1-8 pairs, no pair twice, never a currency against itself. Throws a plain Error (the layout parser turns it into a Fault). */
export function parseFxPairs(value: unknown): FxPair[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > FX_MAX_PAIRS) throw new Error(`Choose 1–${FX_MAX_PAIRS} currency pairs to show.`);
  const seen = new Set<string>();
  return value.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Each currency pair needs a base and a quote.");
    const keys = Object.keys(item);
    if (keys.length !== 2 || !keys.includes("base") || !keys.includes("quote")) throw new Error("Each currency pair needs a base and a quote.");
    const { base, quote } = item as Record<string, unknown>;
    if (!isFxCode(base) || !isFxCode(quote)) throw new Error("Choose currencies from the list.");
    if (base === quote) throw new Error("A currency cannot be shown against itself.");
    if (seen.has(`${base}/${quote}`)) throw new Error("Each currency pair can be shown once.");
    seen.add(`${base}/${quote}`);
    return { base, quote };
  });
}
/** Switching forms keeps the currencies: rates → pairs lists each quote against the base; pairs → rates keeps the first pair's base and the quotes asked against it. */
export const fxPairsOf = (base: FxCode, quotes: readonly FxCode[]): FxPair[] => quotes.slice(0, FX_MAX_PAIRS).map(quote => ({ base, quote }));
export function fxRatesOf(pairs: readonly FxPair[]): { base: FxCode; quotes: FxCode[] } {
  const base = pairs[0]?.base ?? FX_DEFAULT_BASE;
  const quotes = [...new Set(pairs.filter(pair => pair.base === base).map(pair => pair.quote))].slice(0, FX_MAX_QUOTES);
  return { base, quotes: quotes.length ? quotes : FX_DEFAULT_QUOTES.filter(code => code !== base) };
}
/** What the Host watches: one base and every quote any placed widget asks for under it. */
export interface FxWant { base: FxCode; quotes: FxCode[] }

export type FxStatus = "loading" | "ready" | "stale" | "unavailable";
/** One quote with its own dates: the rates come from several central banks, so each currency has its own latest publication and the one before it. */
export interface FxQuoteRate { code: FxCode; rate: number; previous: number | null; date: string; previousDate: string | null }
/** One base as the page receives it: only what the widgets draw. `date` is the newest quote date; each quote carries its own. */
export interface FxSnapshot {
  base: FxCode; status: FxStatus; date: string | null; quotes: FxQuoteRate[];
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
  if (!Array.isArray(s.quotes) || s.quotes.length > FX_CODES.length - 1) throw new Error("Invalid exchange-rate list.");
  const seen = new Set<string>();
  const quotes = s.quotes.map((raw): FxQuoteRate => {
    const q = object(raw);
    if (!isFxCode(q.code) || q.code === s.base || seen.has(q.code)) throw new Error("Invalid quote currency.");
    seen.add(q.code);
    if (!isFxDate(q.date)) throw new Error("Invalid rate date.");
    if (q.previousDate !== null && (!isFxDate(q.previousDate) || q.previousDate >= q.date)) throw new Error("Invalid previous rate date.");
    if ((q.previous === null) !== (q.previousDate === null)) throw new Error("Invalid previous rate.");
    return { code: q.code, rate: positive(q.rate), previous: q.previous === null ? null : positive(q.previous), date: q.date, previousDate: q.previousDate as string | null };
  });
  const updatedAt = stamp(s.updatedAt), checkedAt = stamp(s.checkedAt);
  if (quotes.length && (s.date === null || updatedAt === null)) throw new Error("Missing rate date.");
  if (quotes.length && quotes.reduce((newest, q) => q.date > newest ? q.date : newest, "") !== s.date) throw new Error("Rate date does not match the quotes.");
  return { base: s.base, status: s.status as FxStatus, date: s.date as string | null, quotes, updatedAt, checkedAt };
}
export function parseFxReply(value: unknown): FxSnapshot[] {
  const rows = object(value).rates;
  if (!Array.isArray(rows) || rows.length > FX_CODES.length) throw new Error("Invalid exchange-rate reply.");
  const result = rows.map(parseFxSnapshot);
  if (new Set(result.map(row => row.base)).size !== result.length) throw new Error("Duplicate base currency.");
  return result;
}

// T131 (ADR-115): the daily history behind the widget. Asked of the Host per placed pair; nothing here is saved in a layout.
export const FX_HISTORY_RANGES = ["1M", "3M", "1Y", "5Y"] as const;
export type FxRange = typeof FX_HISTORY_RANGES[number];
export const FX_HISTORY_DEFAULT_RANGE: FxRange = "3M";
export const FX_HISTORY_DAYS: Readonly<Record<FxRange, number>> = { "1M": 31, "3M": 92, "1Y": 366, "5Y": 1827 };
export const FX_HISTORY_MAX_POINTS = 2000;
export const isFxRange = (value: unknown): value is FxRange => typeof value === "string" && (FX_HISTORY_RANGES as readonly string[]).includes(value);
export interface FxHistoryPoint { date: string; rate: number }
export interface FxHistory { base: FxCode; quote: FxCode; range: FxRange; points: FxHistoryPoint[]; fetchedAt: number }
export interface FxHistoryRequest { base: FxCode; quote: FxCode; range: FxRange }
const exactKeys = (value: unknown, keys: readonly string[], what: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid ${what}.`);
  const found = Object.keys(value);
  if (found.length !== keys.length || !keys.every(key => found.includes(key))) throw new Error(`Invalid ${what}.`);
  return value as Record<string, unknown>;
};
/** What the page asks for: exactly a base, a quote and a range. Throws a plain Error. */
export function parseFxHistoryRequest(value: unknown): FxHistoryRequest {
  const r = exactKeys(value, ["base", "quote", "range"], "history request");
  if (!isFxCode(r.base) || !isFxCode(r.quote) || r.base === r.quote) throw new Error("Choose two different currencies from the list.");
  if (!isFxRange(r.range)) throw new Error("Choose a range from the list.");
  return { base: r.base, quote: r.quote, range: r.range };
}
/** What the Host answers with, read strictly: 1-2000 points, dates valid and strictly ascending, every rate finite and positive. */
export function parseFxHistory(value: unknown): FxHistory {
  const h = exactKeys(value, ["base", "quote", "range", "points", "fetchedAt"], "history");
  if (!isFxCode(h.base) || !isFxCode(h.quote) || h.base === h.quote || !isFxRange(h.range)) throw new Error("Invalid history.");
  if (typeof h.fetchedAt !== "number" || !Number.isFinite(h.fetchedAt)) throw new Error("Invalid history time.");
  if (!Array.isArray(h.points) || h.points.length < 1 || h.points.length > FX_HISTORY_MAX_POINTS) throw new Error("Invalid history points.");
  let last = "";
  const points = h.points.map((raw): FxHistoryPoint => {
    const p = exactKeys(raw, ["date", "rate"], "history point");
    if (!isFxDate(p.date) || p.date <= last) throw new Error("Invalid history date.");
    last = p.date;
    return { date: p.date, rate: positive(p.rate) };
  });
  return { base: h.base, quote: h.quote, range: h.range, points, fetchedAt: h.fetchedAt };
}
