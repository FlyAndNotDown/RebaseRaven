import "./syntax-worker-config";
import { highlightSource } from "./highlight";
import { packSyntax } from "./syntax-rows";
import type { SyntaxSource } from "./syntax-requests";

self.onmessage = ({ data }: MessageEvent<SyntaxSource>) => {
  const ranges = highlightSource(data);
  if (!ranges) return self.postMessage(null);
  const payload = packSyntax(ranges);
  self.postMessage(payload, { transfer: [payload.offsets.buffer, payload.tokens.buffer] });
};
