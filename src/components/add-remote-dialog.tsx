import { t, useTranslation } from "@/i18n";
import { useState } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RemoteProbeFeedback, useRemoteUrl } from "./remote-url";

type AddRemoteProps = {
  open: boolean;
  repoPath: string;
  onOpenChange: (open: boolean) => void;
  existingNames: string[];
  onAdd: (name: string, url: string) => Promise<boolean>;
};

export function AddRemoteDialog({ open, ...props }: AddRemoteProps) {
  useTranslation();
  return (
    <Dialog open={open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {/* The form unmounts when the dialog closes, so every open starts fresh. */}
        <AddRemoteForm key={props.repoPath} open={open} {...props} />
      </DialogContent>
    </Dialog>
  );
}

function AddRemoteForm({ repoPath, open, onOpenChange, existingNames, onAdd }: AddRemoteProps) {
  useTranslation();
  const [name, setName] = useState(() =>
    existingNames.some((item) => item.toLowerCase() === "origin") ? "" : "origin",
  );
  const { url, setUrl, next: trimmedUrl, busy: saving, save, testing, test, probe } =
    useRemoteUrl(repoPath, "", onOpenChange, open);
  const trimmedName = name.trim();
  const taken = existingNames.some((item) => item.toLowerCase() === trimmedName.toLowerCase());
  const canSubmit = Boolean(repoPath && trimmedName && trimmedUrl && !taken && !saving && !testing);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (canSubmit) save(() => onAdd(trimmedName, trimmedUrl));
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("git.ui.add_remote")}</DialogTitle>
        <DialogDescription>{t("git.ui.adds_a_remote_to_this_repository_then_fetches_its_branches")}</DialogDescription>
      </DialogHeader>
      <div className="mt-3 grid gap-4">
        <div className="grid gap-2">
          <Label htmlFor="add-remote-name">{t("git.ui.name")}</Label>
          <Input
            id="add-remote-name"
            className="font-mono"
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("git.dynamic.remoteExample")}
          />
          {taken ? (
            <p role="alert" className="text-xs text-destructive">{t("git.dynamic.remoteExists", { name: trimmedName })}</p>
          ) : null}
        </div>
        <div className="grid gap-2">
          <Label htmlFor="add-remote-url">{t("git.ui.url")}</Label>
          <Input
            id="add-remote-url"
            className="font-mono"
            value={url}
            disabled={testing || saving}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://github.com/org/repo.git"
          />
        </div>
        <RemoteProbeFeedback probe={probe} />
      </div>
      <DialogFooter className="mt-4">
        <Button
          type="button"
          variant="outline"
          className="sm:mr-auto"
          disabled={!repoPath || !trimmedUrl || testing || saving}
          onClick={() => void test()}
        >
          {testing ? <Loader2Icon className="animate-spin" /> : null}{t("git.ui.test_connection")}</Button>
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("git.ui.cancel")}</Button>
        <Button type="submit" disabled={!canSubmit}>
          {saving ? <Loader2Icon className="animate-spin" /> : null}{t("git.ui.add")}</Button>
      </DialogFooter>
    </form>
  );
}
