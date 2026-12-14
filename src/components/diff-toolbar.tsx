import { Columns2Icon, CornerDownLeftIcon, ExternalLinkIcon, PilcrowIcon, SquarePenIcon, UnfoldVerticalIcon } from "lucide-react";
import { toast } from "sonner";
import { DiffNavButtons } from "@/components/diff-nav";
import { DiffSearchButton } from "@/components/diff-search";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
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
  const { prefs, setDiffOptions } = useWorkspacePick(["prefs", "setDiffOptions"]);
  const sideBySide = split ?? prefs.diffSplit;
  const ignoreWhitespace = prefs.diffIgnoreWhitespace;
  const fullContext = prefs.diffFullContext;
  const ignoreLineEndings = prefs.diffIgnoreLineEndings || ignoreWhitespace;
  const report = (operation: Promise<unknown>) => { void operation.catch(error => toast.error(errorMessage(error))); };
  return <div className="flex shrink-0 items-center gap-1">
    {textual ? <>
      <DiffSearchButton />
      <DiffNavButtons />
      <HoverTip label={t("git-files.sideBySide")}><Button type="button" size="icon-xs" variant={sideBySide ? "secondary" : "ghost"} aria-pressed={sideBySide} aria-label={t("git-files.sideBySide")} onClick={() => void setDiffOptions({ split: !sideBySide })}><Columns2Icon /></Button></HoverTip>
      <HoverTip label={fullContext ? t("git-files.fullFileHint") : t("git-files.showFullFile")}><Button type="button" size="icon-xs" variant={fullContext ? "secondary" : "ghost"} aria-pressed={fullContext} aria-label={t("git-files.showFullFile")} onClick={() => void setDiffOptions({ fullContext: !fullContext })}><UnfoldVerticalIcon /></Button></HoverTip>
      <HoverTip label={ignoreWhitespace ? t("git-files.whitespaceHint") : t("git-files.hideWhitespace")}><Button type="button" size="icon-xs" variant={ignoreWhitespace ? "secondary" : "ghost"} aria-pressed={ignoreWhitespace} aria-label={t("git-files.hideWhitespace")} onClick={() => void setDiffOptions({ ignoreWhitespace: !ignoreWhitespace })}><PilcrowIcon /></Button></HoverTip>
      <HoverTip label={ignoreLineEndings ? t("git-files.lineEndingsHint") : t("git-files.hideLineEndings")}><Button type="button" size="icon-xs" variant={ignoreLineEndings ? "secondary" : "ghost"} aria-pressed={ignoreLineEndings} aria-label={t("git-files.hideLineEndings")} disabled={ignoreWhitespace} onClick={() => void setDiffOptions({ ignoreLineEndings: !prefs.diffIgnoreLineEndings })}><CornerDownLeftIcon /></Button></HoverTip>
    </> : null}
    {source && allowExternalDiff ? <HoverTip label={t("git-files.openDiffTool")}><Button type="button" size="icon-xs" variant="ghost" aria-label={t("git-files.openDiffTool")} onClick={() => report(openExternalDiff(source))}><ExternalLinkIcon /></Button></HoverTip> : null}
    {source ? <HoverTip label={t("git-files.openEditor")}><Button type="button" size="icon-xs" variant="ghost" aria-label={t("git-files.openEditor")} onClick={() => report(openDiffEditor(source, line))}><SquarePenIcon /></Button></HoverTip> : null}
  </div>;
}
