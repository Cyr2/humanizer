export type Language = "fr" | "en";

/** Words a text in that language cannot do without; a CV made of fragments still has plenty of them. */
const FR = new Set(
  "le la les un une des de du et est à au aux en dans pour par sur avec que qui ne pas plus ce cette ces son sa ses mon ma mes je nous vous il elle ils elles été être avoir a ont".split(
    " ",
  ),
);
const EN = new Set(
  "the a an and of to in for on with at by from is are was were be been has have had this that these those it its my our your their i we you he she they not as or".split(
    " ",
  ),
);

/** Common words of the languages French shares little words with (Spanish, Italian, Portuguese, German). */
const OTHER = new Set(
  "el los las lo como pero más muy está están una del che della sono gli non per più também não uma com isso der die das und ist nicht mit ein eine ich auch".split(
    " ",
  ),
);

export class UnsupportedLanguageError extends Error {
  constructor() {
    super("Langue non prise en charge pour l'instant. Le texte n'a pas été modifié.");
  }
}

/**
 * French or English, from the share of each language's most common words. A text too short to tell (a title, two
 * words) goes to French, the app's language; a long text with neither language's words is refused.
 * shortcut: a word-list heuristic, not a language model; good enough to tell French, English and "other" apart.
 */
export function detectLanguage(text: string): Language | undefined {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const fr = words.filter((w) => FR.has(w)).length;
  const en = words.filter((w) => EN.has(w)).length;
  const other = words.filter((w) => OTHER.has(w)).length;
  const best = Math.max(fr, en);
  if (other > best / 2 && other >= 3) return undefined;
  if (words.length < 12 && best < 3) return fr >= en ? "fr" : "en";
  if (best < 2 || best / words.length < 0.05) return undefined;
  return en > fr ? "en" : "fr";
}
