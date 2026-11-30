import { FX_CURRENCIES, type FxCode } from "../../packages/contracts/fx-rates.js";
import { FX_ALIASES_ZH, FX_NAMES_ZH } from "./fx-names-zh.js";
import type { SelectSearch } from "./select-menu.js";

// T129 (ADR-113): finding a currency by typing. Matches the ISO code, the words of the English name and the Chinese names and aliases; case, accents
// and surrounding spaces do not matter. The lower the rank, the better the match; null means no match. Runs on this device only.
export const fxNormalize = (text: string): string => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
interface Entry { code: string; name: string; zh: string; terms: string[] }
const entries = new Map<string, Entry>(FX_CURRENCIES.map(({ code, name }) => [code, {
  code: code.toLowerCase(), name: fxNormalize(name), zh: FX_NAMES_ZH[code], terms: [FX_NAMES_ZH[code], ...FX_ALIASES_ZH[code]].map(fxNormalize),
}]));
export const FX_RANK = { empty: 0, code: 1, codePrefix: 2, zhExact: 3, zhPrefix: 4, wordStart: 5, nameInside: 6, zhInside: 7 } as const;
/** 0 for every currency when the query is empty; null for no match. Exact code first, then code prefix, Chinese names, then English name words. */
export function fxMatch(query: string, code: string): number | null {
  const entry = entries.get(code); if (!entry) return null;
  const q = fxNormalize(query);
  if (!q) return FX_RANK.empty;
  if (entry.code === q) return FX_RANK.code;
  if (entry.code.startsWith(q)) return FX_RANK.codePrefix;
  if (entry.terms.some(term => term === q)) return FX_RANK.zhExact;
  if (entry.terms.some(term => term.startsWith(q))) return FX_RANK.zhPrefix;
  if (entry.name.startsWith(q) || entry.name.split(/[\s(),'-]+/).some(word => word.startsWith(q))) return FX_RANK.wordStart;
  if (entry.name.includes(q)) return FX_RANK.nameInside;
  if (entry.terms.some(term => term.includes(q))) return FX_RANK.zhInside;
  return null;
}
/** The matching currencies, best first; equal ranks keep the order of the list. */
export function fxSearch(query: string, codes: readonly FxCode[] = FX_CURRENCIES.map(currency => currency.code)): FxCode[] {
  return codes.map((code, order) => ({ code, order, rank: fxMatch(query, code) })).filter((row): row is { code: FxCode; order: number; rank: number } => row.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.order - b.order).map(row => row.code);
}
export const fxChineseName = (code: string): string => (FX_NAMES_ZH as Record<string, string>)[code] ?? "";
/** The search field of both currency pickers. The placeholder option of "Add a currency…" has no code and is never listed. */
export const fxPickerSearch: SelectSearch = {
  label: "Search currencies", placeholder: "Search code or name, e.g. HKD or pataca", empty: "No currency matches",
  match: (query, option) => option.value ? fxMatch(query, option.value) : null, detail: option => fxChineseName(option.value),
};
