/**
 * A text as a tree that knows nothing of how it is printed. The posts and the guide are read into it once, and it is
 * printed as Markdown for the copies of the pages, and as HTML for the feed.
 */

export type Inline = string | { type: "em" | "strong"; of: readonly Inline[] } | { type: "code"; text: string } | { type: "link"; href: string; of: readonly Inline[] };
export type Words = readonly Inline[];

export type Block =
  | { type: "heading"; level: number; words: Words }
  | { type: "p"; words: Words }
  | { type: "list"; items: readonly Words[]; numbered?: boolean }
  /** `numbers` says of each column whether it holds numbers, which stand at its right. */
  | { type: "table"; head: readonly Words[]; rows: readonly (readonly Words[])[]; numbers: readonly boolean[] };

export const heading = (level: number, ...words: Words): Block => ({ type: "heading", level, words });
export const p = (...words: Words): Block => ({ type: "p", words });
export const list = (items: readonly Words[], numbered = false): Block => ({ type: "list", items, numbered });
export const strong = (...of: Words): Inline => ({ type: "strong", of });
export const em = (...of: Words): Inline => ({ type: "em", of });
export const code = (text: string): Inline => ({ type: "code", text });
export const link = (href: string, ...of: Words): Inline => ({ type: "link", href, of });

// ---- Markdown ------------------------------------------------------------ //

/** Only what Markdown would take for a mark where it stands: a text full of backslashes is harder to read for people and for models. */
const plain = (text: string): string => text.replace(/\u00a0/g, " ").replace(/[\\`*|]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])|<(?=[\p{L}/!?])/gu, "\\$&");

function inMarkdown(words: Words): string {
  return words.map((one) => {
    if (typeof one === "string") return plain(one);
    if (one.type === "code") return `\`${one.text}\``;
    const inside = inMarkdown(one.of);
    return one.type === "link" ? `[${inside}](${one.href})` : one.type === "em" ? `*${inside}*` : `**${inside}**`;
  }).join("");
}

/** At its start a line can be taken for a list or a heading. */
const line = (words: Words): string => inMarkdown(words).replace(/^(\d+)([.)])(?=\s)/, "$1\\$2").replace(/^[-+#>](?=\s)/, "\\$&");

const row = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;

export function toMarkdown(blocks: readonly Block[]): string {
  return `${blocks.map((block) => {
    switch (block.type) {
      case "heading": return `${"#".repeat(block.level)} ${inMarkdown(block.words)}`;
      case "p": return line(block.words);
      case "list": return block.items.map((item, i) => `${block.numbered ? `${i + 1}.` : "-"} ${line(item)}`).join("\n");
      case "table": return [row(block.head.map(inMarkdown)), row(block.numbers.map((number) => (number ? "---:" : "---"))), ...block.rows.map((cells) => row(cells.map(inMarkdown)))].join("\n");
    }
  }).join("\n\n")}\n`;
}

// ---- HTML ---------------------------------------------------------------- //

export const escaped = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const inHtml = (words: Words): string => words.map((one) => {
  if (typeof one === "string") return escaped(one);
  if (one.type === "code") return `<code>${escaped(one.text)}</code>`;
  return one.type === "link" ? `<a href="${escaped(one.href)}">${inHtml(one.of)}</a>` : `<${one.type}>${inHtml(one.of)}</${one.type}>`;
}).join("");

export function toHtml(blocks: readonly Block[]): string {
  return blocks.map((block) => {
    switch (block.type) {
      case "heading": return `<h${block.level}>${inHtml(block.words)}</h${block.level}>`;
      case "p": return `<p>${inHtml(block.words)}</p>`;
      case "list": {
        const tag = block.numbered ? "ol" : "ul";
        return `<${tag}>${block.items.map((item) => `<li>${inHtml(item)}</li>`).join("")}</${tag}>`;
      }
      case "table": {
        const cells = (tag: "th" | "td", row: readonly Words[]) => `<tr>${row.map((words) => `<${tag}>${inHtml(words)}</${tag}>`).join("")}</tr>`;
        return `<table><thead>${cells("th", block.head)}</thead><tbody>${block.rows.map((row) => cells("td", row)).join("")}</tbody></table>`;
      }
    }
  }).join("\n");
}
