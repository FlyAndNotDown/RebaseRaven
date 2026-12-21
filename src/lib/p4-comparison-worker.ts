import { p4ComparisonDiff } from "./p4-comparison";
import type { ComparisonJob } from "./compare-p4-text";

self.onmessage = ({ data }: MessageEvent<ComparisonJob>) => {
  try {
    self.postMessage({ value: p4ComparisonDiff(data.source, data.ignoreWhitespace) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
