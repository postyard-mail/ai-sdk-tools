const SKIPPED = ["style", "script", "head", "title"];
const BLOCK = /^\/?(p|div|br|li|tr|h[1-6]|blockquote|table|ul|ol|hr)\b/i;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** The text of an HTML-only email, in one pass: senders choose its length. */
export function htmlToText(html: string): string {
  // Only ASCII: lowering other letters can change the length, and with it every position.
  const lower = html.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  const past = (end: string, from: number) => {
    const at = lower.indexOf(end, from);
    return at === -1 ? html.length : at + end.length;
  };
  let out = "";
  let i = 0;
  while (i < html.length) {
    const open = html.indexOf("<", i);
    if (open === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, open);
    if (html.startsWith("<!--", open)) {
      i = past("-->", open);
      continue;
    }
    const tag = html.slice(open + 1, open + 16);
    if (BLOCK.test(tag)) out += "\n";
    const skipped = SKIPPED.find((name) => new RegExp(`^${name}\\b`, "i").test(tag));
    i = past(">", skipped ? past(`</${skipped}`, open) : open);
  }
  return out
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,6}));/gi, (all, dec, hex, name) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? all;
      const code = dec ? Number(dec) : Number.parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .split("\n")
    .map((line) => line.replace(/[^\S\n]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
