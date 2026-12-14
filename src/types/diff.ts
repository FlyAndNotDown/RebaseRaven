export interface DiffLine {
  kind: "add" | "delete" | "context" | "hunk" | "meta" | string;
  content: string;
  oldLineno: number | null;
  newLineno: number | null;
}

/** Which whitespace differences a diff leaves out; mirrors `DiffWhitespace` in Rust. */
export type DiffWhitespace = "none" | "eol" | "all";

/** How a diff is computed; mirrors `DiffOptions` in Rust. */
export interface DiffOptions {
  whitespace: DiffWhitespace;
  /** Show the whole file instead of a few lines around each change. */
  fullContext: boolean;
}

export type LineEnding = "crlf" | "lf" | "mixed";

/** Set when a diff is mostly the same text with different line endings. */
export interface LineEndingChange {
  from: LineEnding;
  to: LineEnding;
}

export interface FileDiff {
  /** Present when the changes are mostly a line-ending conversion. */
  lineEndings?: LineEndingChange | null;
  /** Present only for an actionable Git worktree or index diff. */
  fingerprint?: string | null;
  path: string;
  oldPath: string | null;
  binary: boolean;
  truncated: boolean;
  lines: DiffLine[];
}

export interface ImageSide {
  dataUrl: string | null;
  size: number;
  /** The stored content is a Git LFS pointer, not the image. */
  lfs: boolean;
  tooLarge: boolean;
}

export interface ImagePair {
  before: ImageSide | null;
  after: ImageSide | null;
}
