import { indexText, type SearchJob } from "./text-search";

self.onmessage = ({ data }: MessageEvent<SearchJob>) => {
  const value = indexText(data);
  self.postMessage({ value }, { transfer: [value.rows.buffer, value.offsets.buffer] });
};
