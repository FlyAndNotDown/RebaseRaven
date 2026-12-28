import { t } from "@/i18n";

// Git provides text. Perforce provides a numeric percentage or explicitly
// clears it when starting a phase without a known total.
export interface ProgressEvent {
  id: string;
  line: string;
  progress?: number | null;
}

function gitProgress(line: string) {
  const match = /(?:^|[\s:])(\d+(?:\.\d+)?)%(?=$|[\s,])/.exec(line);
  if (match) return Math.min(100, Number(match[1]));
  const rebase = /^Rebasing \((\d+)\/(\d+)\)/.exec(line);
  if (!rebase) return undefined;
  // Git announces the current step before attempting it.
  const step = Number(rebase[1]);
  const total = Number(rebase[2]);
  if (step > 0 && step <= total) return Math.floor((step - 1) * 100 / total);
}

export function queueProgress(batch: Map<string, ProgressEvent>, event: ProgressEvent) {
  const { id, line } = event;
  const progress = event.progress === undefined
    ? gitProgress(line) ?? batch.get(id)?.progress
    : event.progress;
  // P4 phases are identifiers. File records start with a depot path.
  const detail = event.progress !== undefined && /^[a-z]+$/.test(line)
    ? t(`p4.progress.${line}`, { defaultValue: line })
    : line;
  batch.set(id, { id, line: detail, progress });
}
