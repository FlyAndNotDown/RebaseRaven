import "./syntax-worker-config";
import { highlightSource } from "./highlight";
import type { SyntaxSource } from "./syntax-requests";

self.onmessage = ({ data }: MessageEvent<SyntaxSource>) => {
  self.postMessage(highlightSource(data));
};
