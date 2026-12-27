import type { TokenRange } from "./diff-text";

export interface SyntaxRows {
  tokenCount: number;
  at: (line: number) => TokenRange[] | undefined;
}

/** The worker transfers two buffers instead of cloning every token object. */
export function packSyntax(rows: TokenRange[][]) {
  const offsets = new Uint32Array(rows.length + 1);
  for (let i = 0; i < rows.length; i++) offsets[i + 1] = offsets[i] + rows[i].length * 3;
  const tokens = new Uint32Array(offsets[rows.length]);
  const classes = new Map<string, number>();
  let cursor = 0;
  for (const row of rows) {
    for (const { start, end, cls } of row) {
      let id = classes.get(cls);
      if (id === undefined) {
        id = classes.size;
        classes.set(cls, id);
      }
      tokens[cursor++] = start;
      tokens[cursor++] = end;
      tokens[cursor++] = id;
    }
  }
  return { offsets, tokens, classes: [...classes.keys()] };
}

export type PackedSyntax = ReturnType<typeof packSyntax>;

/** Materialize only the rows a viewer actually renders. Split panes can share a row. */
export function syntaxRows({ offsets, tokens, classes }: PackedSyntax): SyntaxRows {
  const decoded: TokenRange[][] = [];
  return {
    tokenCount: tokens.length / 3,
    at(line) {
      if (line < 0 || line + 1 >= offsets.length) return undefined;
      if (decoded[line]) return decoded[line];
      const row: TokenRange[] = [];
      for (let i = offsets[line]; i < offsets[line + 1]; i += 3) {
        row.push({ start: tokens[i], end: tokens[i + 1], cls: classes[tokens[i + 2]] });
      }
      decoded[line] = row;
      return row;
    },
  };
}

/** Browsers without module workers already have the token objects locally. */
export function localSyntaxRows(rows: TokenRange[][]): SyntaxRows {
  return { tokenCount: rows.reduce((count, row) => count + row.length, 0), at: line => rows[line] };
}
