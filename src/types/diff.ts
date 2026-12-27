export interface DiffLine {
  kind: "add" | "delete" | "context" | "hunk" | "meta" | string;
  content: string;
  /** Undefined if the CLI did not provide a terminated change line. */
  crlf?: boolean;
  oldLineno: number | null;
  newLineno: number | null;
}

export interface FileDiff {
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
