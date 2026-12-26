import { commonTextEdges } from "./text-boundary";
import { ownValue } from "./record";

export interface TextSpan {
  text: string;
  changed: boolean;
  tone?: "add" | "delete";
}

/** A syntax token within one line, by character offsets into the line's displayed text. */
export interface TokenRange {
  start: number;
  end: number;
  cls: string;
}

export interface StyledSpan extends TextSpan {
  cls: string | null;
}

/** Splits change spans at token boundaries so each piece carries both marks. */
export function styleSpans(spans: TextSpan[], ranges: TokenRange[] | null | undefined): StyledSpan[] {
  if (!ranges?.length) return spans.map((span) => ({ ...span, cls: null }));
  const out: StyledSpan[] = [];
  let offset = 0;
  let next = 0;
  for (const span of spans) {
    const end = offset + span.text.length;
    let cursor = offset;
    while (cursor < end) {
      while (next < ranges.length && ranges[next].end <= cursor) next += 1;
      const range = ranges[next];
      let stop = end;
      let cls: string | null = null;
      if (range && range.start <= cursor) {
        stop = Math.min(end, range.end);
        cls = range.cls;
      } else if (range && range.start < end) {
        stop = range.start;
      }
      out.push({ ...span, text: span.text.slice(cursor - offset, stop - offset), cls });
      cursor = stop;
    }
    offset = end;
  }
  return out;
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  javascript: "javascript",
  typescript: "typescript",
  python: "python",
  rust: "rust",
  csharp: "csharp",
  markup: "markup",
  docker: "docker",
  powershell: "powershell",
  php: "php",
  dart: "dart",
  scala: "scala",
  m: "objectivec",
  mm: "objectivec",
  r: "r",
  pl: "perl",
  patch: "diff",
  diff: "diff",
  gitignore: "ignore",
  dockerignore: "ignore",
  p4ignore: "ignore",
  env: "bash",
  conf: "ini",
  c: "c",
  h: "cpp",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  inl: "cpp",
  ipp: "cpp",
  cs: "csharp",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  swift: "swift",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  json: "json",
  jsonc: "json",
  uproject: "json",
  uplugin: "json",
  rs: "rust",
  py: "python",
  pyi: "python",
  go: "go",
  rb: "ruby",
  lua: "lua",
  sql: "sql",
  css: "css",
  scss: "scss",
  html: "markup",
  htm: "markup",
  xml: "markup",
  svg: "markup",
  vue: "markup",
  svelte: "markup",
  xaml: "markup",
  csproj: "markup",
  vcxproj: "markup",
  props: "markup",
  targets: "markup",
  md: "markdown",
  markdown: "markdown",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  ini: "ini",
  cfg: "ini",
  properties: "ini",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  ps1: "powershell",
  psm1: "powershell",
  bat: "batch",
  cmd: "batch",
  glsl: "glsl",
  vert: "glsl",
  frag: "glsl",
  hlsl: "hlsl",
  usf: "hlsl",
  ush: "hlsl",
  proto: "protobuf",
  graphql: "graphql",
  gql: "graphql",
  cmake: "cmake",
};

const LANGUAGE_BY_NAME: Record<string, string> = {
  dockerfile: "docker",
  makefile: "makefile",
  gnumakefile: "makefile",
  "cmakelists.txt": "cmake",
  ".gitignore": "ignore",
  ".gitattributes": "git",
  ".dockerignore": "ignore",
  ".p4ignore": "ignore",
  ".editorconfig": "ini",
  ".gitconfig": "ini",
  ".p4config": "ini",
  "nginx.conf": "nginx",
};

/**
 * The section heading on a hunk header.
 * `@@ -old,count +new,count @@` is git's range syntax; the line numbers are already in the gutter.
 */
export function hunkLabel(content: string): string {
  const text = content.replace(/[\r\n]+$/, "");
  const match = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@[ \t]?(.*)$/.exec(text);
  return match ? match[1].trim() : text;
}

/** The Prism language for a path, or null when it has none worth highlighting. */
export function languageFor(path: string): string | null {
  const name = (path.replace(/\\/g, "/").split("/").pop() ?? path).replace(/(?:#(?:\d+|head|have|none)|@=?\d+)$/, "").toLowerCase();
  const language = ownValue(LANGUAGE_BY_NAME, name);
  if (language) return language;
  if (name === ".env" || name.startsWith(".env.")) return "bash";
  const dot = name.lastIndexOf(".");
  if (dot < 0) return null;
  return ownValue(LANGUAGE_BY_EXTENSION, name.slice(dot + 1)) ?? null;
}

type DiffTextLine = { kind: string; content: string };

/** Search and syntax offsets both refer to the displayed code, excluding CRs and hunk headers. */
export function visibleDiffText({ kind, content }: DiffTextLine): string {
  if (kind === "hunk") return "";
  return content.includes("\r") ? content.replace(/\r/g, "") : content;
}

export function diffLineSpans(lines: DiffTextLine[]): TextSpan[][] {
  // Paired lines already have character-level changes. Only compute trailing
  // whitespace markers for the remaining lines.
  const spans = new Array<TextSpan[]>(lines.length);
  let index = 0;
  while (index < lines.length) {
    if (lines[index].kind !== "delete") {
      index += 1;
      continue;
    }
    let deleteEnd = index;
    while (deleteEnd < lines.length && lines[deleteEnd].kind === "delete") deleteEnd += 1;
    let addEnd = deleteEnd;
    while (addEnd < lines.length && lines[addEnd].kind === "add") addEnd += 1;
    const deleteCount = deleteEnd - index;
    const addCount = addEnd - deleteEnd;
    const pairs = Math.min(deleteCount, addCount);
    for (let pair = 0; pair < pairs; pair += 1) {
      const removed = lines[index + pair].content;
      const added = lines[deleteEnd + pair].content;
      const { start, suffix } = commonTextEdges(removed, added);
      spans[index + pair] = changedSpans(removed, start, suffix);
      spans[deleteEnd + pair] = changedSpans(added, start, suffix);
    }
    index = addEnd;
  }
  for (let i = 0; i < lines.length; i++) {
    const row = spans[i] ?? emphasizeWhitespace(lines[i]);
    spans[i] = lines[i].content.includes("\r") ? revealReturns(row) : row;
  }
  return spans;
}

function emphasizeWhitespace(line: DiffTextLine): TextSpan[] {
  if (line.kind !== "add" && line.kind !== "delete") return unchanged(line.content);
  const cr = line.content.endsWith("\r");
  const content = cr ? line.content.slice(0, -1) : line.content;
  // A suffix regex retries the entire run at each position in a long indent.
  let start = content.length;
  while (start > 0 && (content[start - 1] === " " || content[start - 1] === "\t")) start--;
  return changedSpans(content, start, 0);
}

function unchanged(content: string): TextSpan[] {
  return content ? [{ text: content, changed: false }] : [];
}

function changedSpans(content: string, start: number, suffix: number): TextSpan[] {
  const end = content.length - suffix;
  const parts: TextSpan[] = [];
  if (start > 0) parts.push({ text: content.slice(0, start), changed: false });
  if (end > start) parts.push({ text: content.slice(start, end), changed: true });
  if (end < content.length) parts.push({ text: content.slice(end), changed: false });
  return parts;
}

/** Approximate monospace width: tabs expand to the next stop of 4, wide CJK characters take two cells. */
export function textColumns(text: string): number {
  // Most source lines need no tabs, CR handling or wide/supplementary characters.
  if (!/[\t\r\u1100-\uffff]/.test(text)) return text.length;
  let columns = 0;
  for (const char of text) {
    if (char === "\t") columns += 4 - (columns % 4);
    else if (char === "\r") continue;
    else columns += (char.codePointAt(0) ?? 0) >= 0x1100 && isWide(char) ? 2 : 1;
  }
  return columns;
}

function isWide(char: string) {
  return /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|[\u{20000}-\u{3fffd}]/u.test(
    char,
  );
}

function revealReturns(row: TextSpan[]): TextSpan[] {
  let after = false;
  const out: TextSpan[] = [];
  for (const span of row) {
    const parts = span.text.split("\r");
    parts.forEach((part, partIndex) => {
      if (partIndex > 0 && span.changed) after = true;
      if (!part) return;
      out.push({ text: part, changed: span.changed || after, tone: span.tone });
    });
  }
  return out;
}
