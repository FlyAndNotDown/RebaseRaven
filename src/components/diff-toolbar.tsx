import { ChevronDownIcon, ChevronUpIcon, Columns2Icon, ExternalLinkIcon, PilcrowIcon, SquarePenIcon } from "lucide-react";
import { toast } from "sonner";
import { DiffSearchButton, useDiffSearch } from "@/components/diff-search";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import { useDiffBlame } from "@/components/line-blame";
import { t, useTranslation } from "@/i18n";
import { openDiffEditor, openExternalDiff, type DiffToolSource } from "@/lib/diff-tools";
import { errorMessage } from "@/lib/git";
import { useWorkspacePick } from "@/state/workspace-context";

export function DiffToolbar({ textual, source, line = null, split, allowExternalDiff = true }: {
  textual: boolean;
  source?: DiffToolSource | null;
  line?: number | null;
  split?: boolean;
  allowExternalDiff?: boolean;
}) {
  useTranslation();
  const blame = useDiffBlame();
  const { prefs, setDiffOptions } = useWorkspacePick(["prefs", "setDiffOptions"]);
  const preview = useDiffSearch()?.preview;
  const sideBySide = split ?? prefs.diffSplit;
  const ignoreWhitespace = prefs.diffIgnoreWhitespace;
  const report = (operation: Promise<unknown>) => { void operation.catch(error => toast.error(errorMessage(error))); };
  return <div className="flex shrink-0 items-center gap-1">
    {textual ? <>
      {preview && preview.starts.length > 1 && (
        <div className="flex items-center border-r pr-1">
          <span role="status" className="hidden px-1 text-[11px] text-muted-foreground tabular-nums @[26rem]/diff:inline">
            {preview.index < 0 ? "–" : preview.index + 1} / {preview.starts.length}
          </span>
          <HoverTip label={t("git-files.previousChange") + " (Shift+F7)"}>
            <Button type="button" variant="ghost" size="icon-xs" disabled={preview.index <= 0}
              aria-label={t("git-files.previousChange")} onClick={() => preview.move(-1)}><ChevronUpIcon /></Button>
          </HoverTip>
          <HoverTip label={t("git-files.nextChange") + " (F7)"}>
            <Button type="button" variant="ghost" size="icon-xs" disabled={preview.index === preview.starts.length - 1}
              aria-label={t("git-files.nextChange")} onClick={() => preview.move(1)}><ChevronDownIcon /></Button>
          </HoverTip>
        </div>
      )}
      {blame?.toggle}
      <DiffSearchButton />
      <HoverTip label={t("git-files.sideBySide")}><Button type="button" size="icon-xs" variant={sideBySide ? "secondary" : "ghost"} aria-pressed={sideBySide} aria-label={t("git-files.sideBySide")} onClick={() => void setDiffOptions({ split: !sideBySide })}><Columns2Icon /></Button></HoverTip>
      <HoverTip label={ignoreWhitespace ? t("git-files.whitespaceHint") : t("git-files.hideWhitespace")}><Button type="button" size="icon-xs" variant={ignoreWhitespace ? "secondary" : "ghost"} aria-pressed={ignoreWhitespace} aria-label={t("git-files.hideWhitespace")} onClick={() => void setDiffOptions({ ignoreWhitespace: !ignoreWhitespace })}><PilcrowIcon /></Button></HoverTip>
    </> : null}
    {source && allowExternalDiff ? <HoverTip label={t("git-files.openDiffTool")}><Button type="button" size="icon-xs" variant="ghost" aria-label={t("git-files.openDiffTool")} onClick={() => report(openExternalDiff(source))}><ExternalLinkIcon /></Button></HoverTip> : null}
    {source ? <HoverTip label={t("git-files.openEditor")}><Button type="button" size="icon-xs" variant="ghost" aria-label={t("git-files.openEditor")} onClick={() => report(openDiffEditor(source, line))}><SquarePenIcon /></Button></HoverTip> : null}
  </div>;
}
