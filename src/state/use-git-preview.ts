import { errorMessage } from "@/lib/native-error";
import { useReadRequest } from "./use-read-request";

type Load<T> = () => Promise<T>;

/** Memoize the loader with every input that identifies the native preview. */
export function useGitPreview<T>(load: Load<T> | null, delay = 0) {
  const { result, loading, retry } = useReadRequest(load, delay);
  return {
    value: result?.status === "ready" ? result.value : null,
    error: result?.status === "error" ? errorMessage(result.error) : null,
    loading,
    reload: retry,
  };
}
