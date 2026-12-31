/** Words in a brand's lists: typed one by one or with commas, each once, whatever its capitals. */
export const MAX_BRAND_WORDS = 50;

export function addWords(words: string[], typed: string): string[] {
  const next = [...words];
  for (const w of typed.split(",").map((p) => p.trim()).filter(Boolean)) {
    if (next.length < MAX_BRAND_WORDS && !next.some((x) => x.toLowerCase() === w.toLowerCase())) next.push(w);
  }
  return next;
}
