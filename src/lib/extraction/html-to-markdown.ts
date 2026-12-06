/**
 * EDGAR exhibit HTML → markdown, keeping tables intact.
 *
 * Generic HTML→markdown table plugins misalign SEC financial tables, which use
 * spacer columns, put "$" / ")" / "%" in their own cells, and stack multi-row
 * colspan headers ("Three Months Ended September 30," over "2025 | 2026").
 * Losing column↔period alignment is the main way extraction goes wrong, so
 * tables get a dedicated converter here:
 *
 *   1. expand colspans into a grid
 *   2. glue currency/paren/percent fragments onto their number
 *   3. drop columns that are empty in every body row
 *   4. flatten the header rows into one header per surviving column, repeating
 *      a spanning header ("Three Months Ended …") across each column it covers
 *
 * Text is kept verbatim (no markdown escaping, no emphasis markers) so that the
 * quotes the model returns can be string-matched against this output.
 */
import TurndownService from "turndown";

/**
 * Bump whenever output can change for the same input. Extracted observations
 * record it, so quotes verified against older text get re-validated.
 */
export const CONVERTER_VERSION = "html-md@1";

type El = HTMLElement;

const BLOCK = new Set(["P", "DIV", "BR", "LI", "TR", "TD", "TH", "TABLE", "H1", "H2", "H3", "H4", "H5", "H6"]);

/** Visible text of a node, with block boundaries turned into spaces. */
function textOf(node: Node): string {
  let out = "";
  const walk = (n: Node) => {
    if (n.nodeType === 3) out += n.nodeValue ?? "";
    else if (n.nodeType === 1) {
      const el = n as El;
      if (isHidden(el)) return;
      const block = BLOCK.has(el.nodeName.toUpperCase());
      if (block) out += " ";
      el.childNodes.forEach(walk);
      if (block) out += " ";
    }
  };
  walk(node);
  return clean(out);
}

const clean = (s: string) => s.replace(/[   ]/g, " ").replace(/[​-‍﻿]/g, "").replace(/\s+/g, " ").trim();

function isHidden(el: El): boolean {
  const style = el.getAttribute?.("style") ?? "";
  return /display:\s*none/i.test(style);
}

interface Cell {
  text: string;
  start: number;
  span: number;
}

const PREFIX_FRAGMENT = /^(\$|€|£|¥|US\$|\(|\(\$|\$\()$/;
const SUFFIX_FRAGMENT = /^(\)|%|\)%|%\)|pts?\.?|bps|x)$/i;
const NUMERIC = /\d/;

function rowsOf(table: El): El[][] {
  const trs = Array.from(table.querySelectorAll("tr")).filter((tr) => {
    // Skip rows of nested tables; they're handled by their own table rule.
    let p = tr.parentNode as El | null;
    while (p && p.nodeName.toUpperCase() !== "TABLE") p = p.parentNode as El | null;
    return p === table;
  }) as El[];
  return trs.map((tr) => Array.from(tr.children).filter((c) => /^T[DH]$/i.test(c.nodeName)) as El[]);
}

/** Convert a table element to markdown. Returns plain paragraphs for layout tables. */
export function tableToMarkdown(table: El): string {
  // 1. Grid with colspans.
  const raw: Cell[][] = rowsOf(table).map((tds) => {
    let col = 0;
    return tds.map((td) => {
      const span = Math.max(1, Number(td.getAttribute("colspan")) || 1);
      const cell = { text: textOf(td), start: col, span };
      col += span;
      return cell;
    });
  });
  const rows = raw.filter((r) => r.some((c) => c.text));
  if (!rows.length) return "";

  // 2. Glue "$" / "(" with the following cell, keeping the value at the prefix's
  //    position (non-"$" values in the same column start there too), and glue
  //    ")" / "%" onto the previous cell.
  for (const row of rows) {
    for (let i = 0; i < row.length; i++) {
      const t = row[i].text;
      if (PREFIX_FRAGMENT.test(t)) {
        const next = row.slice(i + 1).find((c) => c.text);
        if (next) { row[i].text = t + next.text; next.text = ""; }
      } else if (SUFFIX_FRAGMENT.test(t)) {
        const prev = row.slice(0, i).reverse().find((c) => c.text);
        if (prev && NUMERIC.test(prev.text)) { prev.text += t; row[i].text = ""; }
      }
    }
  }

  const width = Math.max(...rows.map((r) => r.reduce((n, c) => Math.max(n, c.start + c.span), 0)));

  // Title rows: a single text cell spanning most of the table → caption above it.
  const captions: string[] = [];
  const isTitleRow = (r: Cell[]) => {
    const filled = r.filter((c) => c.text);
    return filled.length === 1 && filled[0].span >= Math.max(2, width * 0.6);
  };
  while (rows.length > 1 && isTitleRow(rows[0])) captions.push(rows.shift()!.find((c) => c.text)!.text);

  const colHasText = (rs: Cell[][]) => {
    const has = new Array<boolean>(width).fill(false);
    for (const r of rs) for (const c of r) if (c.text) has[c.start] = true;
    return has;
  };
  const labelCol = colHasText(rows).indexOf(true);
  // Header rows: leading rows with text outside the label column but no data
  // values there (period words, years and "% Change" are header text, not data).
  // A row with only a label ("Assets") is a body section heading, not a header.
  const isHeaderRow = (r: Cell[]) => {
    const others = r.filter((c) => c.text && c.start !== labelCol);
    return others.length > 0 && !others.some((c) => isData(c.text));
  };
  let headerCount = 0;
  while (headerCount < rows.length - 1 && isHeaderRow(rows[headerCount])) headerCount++;
  const header = rows.slice(0, headerCount);
  const body = rows.slice(headerCount);

  // 3. Surviving columns: those with text in any body row (or any row if no body).
  const keepMask = colHasText(body.length ? body : rows);
  const keep = keepMask.map((k, i) => (k ? i : -1)).filter((i) => i >= 0);

  // Layout table (bullets, signature blocks, single-column text) → paragraphs.
  const numericCells = body.flat().filter((c) => c.text && c.start !== labelCol && NUMERIC.test(c.text)).length;
  if (keep.length <= 1 || numericCells === 0) {
    return rows.map((r) => r.map((c) => c.text).filter(Boolean).join(" ")).join("\n\n");
  }

  // 4. Flatten headers: each header cell applies to every kept column it spans;
  //    if it spans none, attach it to the nearest kept column to its right.
  const headerText = keep.map(() => [] as string[]);
  for (const r of header) {
    for (const c of r) {
      if (!c.text) continue;
      let idx = keep.map((k, j) => (k >= c.start && k < c.start + c.span ? j : -1)).filter((j) => j >= 0);
      if (!idx.length) {
        const right = keep.findIndex((k) => k >= c.start);
        idx = [right >= 0 ? right : keep.length - 1];
      }
      for (const j of idx) headerText[j].push(c.text);
    }
  }

  const cellAt = (r: Cell[], k: number) => r.find((c) => c.start === k)?.text ?? "";
  const esc = (s: string) => s.replace(/\|/g, "\\|");
  const line = (cells: string[]) => `| ${cells.map(esc).join(" | ")} |`;

  // 5. Merge neighbouring columns that share a header and are never both filled
  //    in a row: leftover split columns (e.g. "$" values vs plain values).
  let cols = keep.map((k, j) => ({ head: headerText[j].join(" "), values: body.map((r) => cellAt(r, k)) }));
  for (let j = cols.length - 1; j > 0; j--) {
    const a = cols[j - 1], b = cols[j];
    if (j - 1 === 0 && keep[0] === labelCol) continue; // never merge into the label column
    if (a.head !== b.head) continue;
    if (a.values.some((v, i) => v && b.values[i])) continue;
    a.values = a.values.map((v, i) => v || b.values[i]);
    cols = cols.filter((_, i) => i !== j);
  }

  const out = [
    ...captions.map((c) => `${c}\n`),
    line(cols.map((c) => c.head)),
    line(cols.map(() => "---")),
    ...body.map((_, i) => line(cols.map((c) => c.values[i]))),
  ];
  // Text in a dropped column of a body row would be lost; surface it rather than drop data.
  const lost = body.flatMap((r) => r.filter((c) => c.text && !keepMask[c.start]).map((c) => c.text));
  if (lost.length) out.push("", lost.join(" "));
  return out.join("\n");
}

const MONTH_DAY = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2}\b/gi;

/** True when a cell holds a data value rather than header text like "September 30, 2026" or "Q3'26". */
function isData(s: string): boolean {
  const rest = s
    .replace(/\(\d{1,2}\)/g, "") // footnote markers
    .replace(MONTH_DAY, "")
    .replace(/\b(?:19|20)\d\d\b/g, "")
    .replace(/\b(?:Q[1-4]|[1-4]Q|H[12]|FY)\s*'?\d{0,4}\b/gi, "")
    .replace(/'\d\d\b/g, "");
  return /\d/.test(rest);
}

export function htmlToMarkdown(html: string): string {
  // Inline-XBRL header blocks are hidden metadata.
  html = html.replace(/<ix:header>[\s\S]*?<\/ix:header>/gi, "");

  const td = new TurndownService({ headingStyle: "atx", bulletListMarker: "-" });
  td.escape = (s: string) => s; // keep text verbatim for quote matching
  td.remove(["style", "script", "head", "title"]);
  td.addRule("hidden", { filter: (n) => isHidden(n as El), replacement: () => "" });
  td.addRule("plain-inline", {
    filter: (n) => ["B", "STRONG", "I", "EM", "U", "A", "FONT", "SUP", "SUB"].includes(n.nodeName.toUpperCase()),
    replacement: (content) => content,
  });
  td.addRule("img", {
    filter: "img",
    replacement: (_c, n) => {
      const alt = clean((n as El).getAttribute("alt") ?? "");
      return alt ? `\n\n[image: ${alt}]\n\n` : "";
    },
  });
  td.addRule("table", {
    filter: "table",
    replacement: (_content, node) => `\n\n${tableToMarkdown(node as El)}\n\n`,
  });

  return td
    .turndown(html)
    .replace(/[   ]/g, " ")
    .replace(/[​-‍﻿]/g, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim() + "\n";
}
