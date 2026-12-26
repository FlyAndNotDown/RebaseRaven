import { startTransition, useEffect, useMemo, useState } from "react";
import { languageFor } from "@/lib/diff-text";
import type { SyntaxRows } from "./syntax-rows";
import { requestSyntax, type SyntaxSource } from "./syntax-requests";

export function useSyntax(source: SyntaxSource | null) {
  const [paint, setPaint] = useState<{ source: SyntaxSource; ranges: SyntaxRows | null } | null>(null);
  // Release the old text and tokens even if the next viewer has no grammar.
  if (paint && paint.source !== source) setPaint(null);
  useEffect(() => {
    if (!source) return;
    let cancel: (() => void) | undefined;
    // Coalesce rapid changes before copying text to the worker.
    const timer = window.setTimeout(() => {
      cancel = requestSyntax(source, ranges => {
        startTransition(() => setPaint({ source, ranges }));
      });
    }, 16);
    return () => {
      window.clearTimeout(timer);
      cancel?.();
    };
  }, [source]);
  return paint?.source === source ? paint.ranges : null;
}

export function useFileSyntax(path: string, lines: string[] | null) {
  const language = languageFor(path);
  const source = useMemo<SyntaxSource | null>(() =>
    language && lines ? { kind: "text", language, lines } : null, [language, lines]);
  return useSyntax(source);
}
