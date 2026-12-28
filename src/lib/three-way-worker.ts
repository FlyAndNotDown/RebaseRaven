import { threeWayText } from "./three-way-text";

self.onmessage = ({ data }: MessageEvent<Parameters<typeof threeWayText>>) => {
  try {
    self.postMessage({ value: threeWayText(...data) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
