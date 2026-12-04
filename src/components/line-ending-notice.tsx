import { CornerDownLeftIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t, useTranslation } from "@/i18n";
import { diffOptions } from "@/lib/prefs";
import { useGitPick } from "@/state/git-context";
import type { LineEnding, LineEndingChange } from "@/types/git";

function endingName(ending: LineEnding) {
  return ending === "mixed" ? t("git-files.lineEndingMixed") : ending.toUpperCase();
}

/** Explains a diff that is mostly a line-ending conversion, and offers to hide it. */
export function LineEndingNotice({ change }: { change?: LineEndingChange | null }) {
  useTranslation();
  const { prefs, setDiffOptions } = useGitPick(["prefs", "setDiffOptions"]);
  if (!change || diffOptions(prefs).whitespace !== "none") return null;
  return <div role="status" className="flex shrink-0 items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
    <CornerDownLeftIcon className="size-3.5 shrink-0" />
    <span className="min-w-0 flex-1 truncate">{t("git-files.lineEndingsChanged", { from: endingName(change.from), to: endingName(change.to) })}</span>
    <Button type="button" size="xs" variant="outline" onClick={() => void setDiffOptions({ ignoreLineEndings: true })}>{t("git-files.ignoreLineEndings")}</Button>
  </div>;
}
