import type { SyntaxSource } from "./syntax-requests";
import Prism from "prismjs";
// Order matters: each grammar extends the ones imported before it.
import "prismjs/components/prism-c";
import "prismjs/components/prism-cpp";
import "prismjs/components/prism-csharp";
import "prismjs/components/prism-java";
import "prismjs/components/prism-kotlin";
import "prismjs/components/prism-swift";
import "prismjs/components/prism-typescript";
import "prismjs/components/prism-jsx";
import "prismjs/components/prism-tsx";
import "prismjs/components/prism-json";
import "prismjs/components/prism-rust";
import "prismjs/components/prism-python";
import "prismjs/components/prism-go";
import "prismjs/components/prism-ruby";
import "prismjs/components/prism-lua";
import "prismjs/components/prism-sql";
import "prismjs/components/prism-scss";
import "prismjs/components/prism-markdown";
import "prismjs/components/prism-yaml";
import "prismjs/components/prism-toml";
import "prismjs/components/prism-bash";
import "prismjs/components/prism-powershell";
import "prismjs/components/prism-batch";
import "prismjs/components/prism-glsl";
import "prismjs/components/prism-hlsl";
import "prismjs/components/prism-protobuf";
import "prismjs/components/prism-graphql";
import "prismjs/components/prism-cmake";
import "prismjs/components/prism-makefile";
import "prismjs/components/prism-docker";
import "prismjs/components/prism-markup-templating";
import "prismjs/components/prism-php";
import "prismjs/components/prism-dart";
import "prismjs/components/prism-scala";
import "prismjs/components/prism-objectivec";
import "prismjs/components/prism-r";
import "prismjs/components/prism-perl";
import "prismjs/components/prism-diff";
import "prismjs/components/prism-git";
import "prismjs/components/prism-ignore";
import "prismjs/components/prism-nginx";
import type { TokenRange } from "@/lib/diff-text";

/** Prism token types folded into the handful of colors the theme defines. */
const TOKEN_CLASS: Record<string, string> = {
  inserted: "inserted",
  deleted: "deleted",
  coord: "comment",
  bold: "keyword",
  italic: "string",
  comment: "comment",
  prolog: "comment",
  doctype: "comment",
  cdata: "comment",
  string: "string",
  char: "string",
  "template-string": "string",
  "attr-value": "string",
  url: "string",
  regex: "regex",
  keyword: "keyword",
  important: "keyword",
  atrule: "keyword",
  directive: "keyword",
  macro: "keyword",
  boolean: "constant",
  constant: "constant",
  symbol: "constant",
  entity: "constant",
  number: "number",
  function: "function",
  "function-definition": "function",
  "class-name": "type",
  builtin: "type",
  namespace: "type",
  property: "property",
  "attr-name": "property",
  key: "property",
  tag: "tag",
  selector: "tag",
  variable: "variable",
  parameter: "variable",
  operator: "operator",
  punctuation: "punct",
};

/** Long minified lines can make Prism's regexes crawl. */
const MAX_LINE = 2000;
const MAX_TOTAL = 400_000;

// INI is line-oriented. A single configuration value can exceed Prism's line
// budget, but only the first '=' is needed to color the entire assignment.
function iniRanges(line: string): TokenRange[] {
  const start = line.length - line.trimStart().length;
  const end = line.trimEnd().length;
  if (start >= end) return [];
  if (line[start] === ";" || line[start] === "#") return [{ start, end, cls: "comment" }];
  if (line[start] === "[") {
    const close = line.indexOf("]", start + 1);
    const stop = close < 0 ? end : close;
    return stop > start + 1 ? [{ start: start + 1, end: stop, cls: "tag" }] : [];
  }
  const equal = line.indexOf("=", start);
  if (equal <= start) return [];
  const keyEnd = line.slice(0, equal).trimEnd().length;
  const ranges = [{ start, end: keyEnd, cls: "property" }];
  const valueStart = line.length - line.slice(equal + 1).trimStart().length;
  if (valueStart < end) ranges.push({ start: valueStart, end, cls: "string" });
  return ranges;
}

// Bound both the scan and the number of spans in editable merge previews.
function highlightIni(lines: string[]): TokenRange[][] {
  let remaining = 2 * 1024 * 1024;
  return lines.map((line, index) => {
    if (index >= 20_000 || line.length > remaining) return [];
    remaining -= line.length;
    return iniRanges(line);
  });
}

type Flat = { text: string; cls: string | null };

function tokenClass(token: Prism.Token): string | null {
  if (token.type === "title") return TOKEN_CLASS["class-name"];
  const direct = TOKEN_CLASS[token.type];
  if (direct) return direct;
  const aliases = Array.isArray(token.alias) ? token.alias : token.alias ? [token.alias] : [];
  for (const alias of aliases) {
    if (TOKEN_CLASS[alias]) return TOKEN_CLASS[alias];
  }
  return null;
}

function flatten(stream: Prism.TokenStream, inherited: string | null, out: Flat[]) {
  if (typeof stream === "string") {
    out.push({ text: stream, cls: inherited });
    return;
  }
  if (Array.isArray(stream)) {
    for (const item of stream) flatten(item, inherited, out);
    return;
  }
  flatten(stream.content, tokenClass(stream) ?? inherited, out);
}

// Prism's greedy generic-function rule rescans even long comments in full.
// A TypeScript call with type arguments needs both brackets in the same block.
const plainTypeScript = new WeakMap<Prism.Grammar, Prism.Grammar>();
function blockGrammar(text: string, grammar: Prism.Grammar) {
  if (grammar !== Prism.languages.typescript && grammar !== Prism.languages.tsx) return grammar;
  const open = text.indexOf("<");
  if (open >= 0 && text.indexOf(">", open + 1) >= 0) return grammar;
  let plain = plainTypeScript.get(grammar);
  if (!plain) {
    plain = { ...grammar };
    if ("generic-function" in plain) delete plain["generic-function"];
    plainTypeScript.set(grammar, plain);
  }
  return plain;
}

/** Tokenizes consecutive lines as one block and returns ranges per line. */
function tokenizeBlock(texts: string[], grammar: Prism.Grammar): TokenRange[][] {
  const out: TokenRange[][] = texts.map(() => []);
  const flat: Flat[] = [];
  const text = texts.join("\n");
  flatten(Prism.tokenize(text, blockGrammar(text, grammar)), null, flat);
  let line = 0;
  let column = 0;
  for (const piece of flat) {
    const parts = piece.text.split("\n");
    parts.forEach((part, index) => {
      if (index > 0) {
        line += 1;
        column = 0;
      }
      if (part && piece.cls && line < out.length) {
        out[line].push({ start: column, end: column + part.length, cls: piece.cls });
      }
      column += part.length;
    });
  }
  return out;
}

type DiffRow = { kind: string; text: string };

/** Plain text uses the new side only. In a diff, each side needs its own
 * multiline context, and unchanged rows take their colors from the new side. */
function highlightRows(texts: string[], language: string, diff?: DiffRow[]): TokenRange[][] | null {
  if (language === "ini") return highlightIni(texts);
  const grammar = Prism.languages[language];
  if (!grammar) return null;

  const oldSide: number[] = [];
  const newSide: number[] = [];
  const result: TokenRange[][] = texts.map(() => []);
  let remaining = MAX_TOTAL;
  const flush = (side: number[]) => {
    if (!side.length) return;
    const ranges = tokenizeBlock(side.map(index => texts[index]), grammar);
    side.forEach((index, position) => {
      if (side === newSide || diff?.[index].kind === "delete") {
        result[index] = ranges[position];
      }
    });
    side.length = 0;
  };

  for (let index = 0; index < texts.length; index++) {
    const kind = diff?.[index].kind ?? "add";
    const length = texts[index].length;
    // Never feed a minified line to Prism or join unrelated tokens across it.
    // A skipped addition must not interrupt a multiline token on the old side.
    if (kind === "hunk" || length > MAX_LINE) {
      if (kind !== "add") flush(oldSide);
      if (kind !== "delete") flush(newSide);
      continue;
    }
    if (length + 1 > remaining) break;
    remaining -= length + 1;
    if (kind !== "add") oldSide.push(index);
    if (kind !== "delete") newSide.push(index);
  }
  flush(oldSide);
  flush(newSide);
  return remaining === MAX_TOTAL ? null : result;
}

export function highlightText(lines: string[], language: string): TokenRange[][] | null {
  return highlightRows(lines, language);
}

export function highlightDiff(lines: DiffRow[], language: string): TokenRange[][] | null {
  const texts = lines.map(line => line.kind === "hunk" ? "" : line.text);
  return highlightRows(texts, language, lines);
}

export function highlightSource(source: SyntaxSource) {
  return source.kind === "diff"
    ? highlightDiff(source.lines, source.language)
    : highlightText(source.lines, source.language);
}
