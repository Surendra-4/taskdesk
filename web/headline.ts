// Markdown marks out of a line of text, for one-line previews: the folded done card (Chat.tsx) and the hover peek
// (Peek.tsx). Pure, tested in headline.test.ts.

/** `text` without `*`, backticks and `_`/`__` emphasis. An underscore inside a name (`parse_date`, `MAX_RETRIES`) is
 *  not a mark, as in Markdown itself, and stays. */
export function noMarks(text: string): string {
  return text
    .replace(/(^|[^\p{L}\p{N}_])(__?)(?=\S)(.+?)(?<=\S)\2(?![\p{L}\p{N}_])/gu, "$1$3")
    .replace(/[*`]/g, "");
}

/** The first sentence of a summary as plain text, for a one-line preview. */
export function headline(md: string): string {
  const line = md.split("\n").map((l) => noMarks(l.replace(/^[#>*\-\s]+/, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")).trim()).find(Boolean) ?? "";
  const m = /^(.+?[.!?])(\s|$)/.exec(line);
  return m ? m[1] : line;
}
