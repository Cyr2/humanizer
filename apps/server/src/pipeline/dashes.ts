/** Inline code and URLs keep their characters: changing them would break the code or the link. */
const PROTECTED = /(`[^`\n]*`|\bhttps?:\/\/[^\s<>"]+|\bwww\.[^\s<>"]+)/;

// [^\S\n]: any space on the line (non-breaking ones included), never the line break itself.
const AT_TEXT_START = /(^|\n)[^\S\n]*—+[^\S\n]*/g;
const AT_LINE_START = /(\n)[^\S\n]*—+[^\S\n]*/g;
const ANYWHERE = /[^\S\n]*—+[^\S\n]*/g;

/**
 * The owner's strict rule: no em dash « — » in anything the tool hands back, in any language or format. The model
 * rewrites dashes inside sentences; this check, without AI, catches every one left (separators in titles, CV lines,
 * contents, lists, or one the model missed) and makes it a hyphen between spaces: « JVais — Full-Stack Developer »
 * becomes « JVais - Full-Stack Developer ». A dash opening a line becomes « - ». The en dash « – » of ranges
 * (« 2025 – 2026 ») is another character and stays.
 */
export function withoutEmDashes(text: string): string {
  if (!text.includes("—")) return text;
  return text
    .split(PROTECTED)
    .map((part, i) => {
      // Odd parts are the code and URLs the split kept.
      if (i % 2 === 1) return part;
      // Only the text's own start opens a line; a later part starts right after a URL or code.
      return part.replace(i === 0 ? AT_TEXT_START : AT_LINE_START, "$1- ").replace(ANYWHERE, " - ");
    })
    .join("");
}
