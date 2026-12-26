import { activityApi } from "@/lib/activity";
import { t, useTranslation } from "@/i18n";
import { useEffect, useState, useSyncExternalStore } from "react";
import { subscribeNativeEvent } from "@/state/native-events";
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
import { gitApi } from "@/lib/git";
import { createAskpassQueue, type AskpassPrompt } from "@/lib/askpass-queue";
import { useActivitySelector } from "@/state/activity-context";

const SECRET = /password|passphrase|token|pin\b|secret/i;
const YES_NO = /\(yes\/no/i;
const NO_OWNERS = new Map<string, string>();

/** Answers the username, password, and passphrase prompts git and ssh raise. */
export function AskpassDialog() {
  const [queue] = useState(() => createAskpassQueue(
    (id, answer) => gitApi.answerAskpass(id, answer),
    (activityId) => activityApi.cancel(activityId),
  ));
  const prompts = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);

  useEffect(() => {
    const unsubscribe = subscribeNativeEvent<AskpassPrompt>("askpass-prompt", queue.enqueue);
    return () => {
      unsubscribe();
      queue.dispose();
    };
  }, [queue]);

  const owners = useActivitySelector(items => {
    if (!prompts.length) return NO_OWNERS;
    const labels = new Map<string, string>();
    for (const prompt of prompts) {
      if (!prompt.activityId) continue;
      const owner = items.find(item => item.id === prompt.activityId);
      if (owner) labels.set(owner.id, owner.label);
    }
    return labels;
  }, (a, b) => a.size === b.size && [...a].every(([id, label]) => b.get(id) === label));

  // Only the owners of pending prompts matter. Transfer progress in other
  // activities must not keep rendering the dialog or interrupt text entry.
  useEffect(() => {
    if (prompts.length) queue.releaseInactive(new Set(owners.keys()));
  }, [prompts, owners, queue]);

  const current = prompts.find(item => !item.activityId || owners.has(item.activityId)) ?? null;

  function respond(item: AskpassPrompt, answer: string | null) {
    void queue.respond(item.id, answer);
  }

  return (
    <Dialog
      open={current !== null}
      onOpenChange={(open) => {
        if (!open && current) respond(current, null);
      }}
    >
      <DialogContent className="sm:max-w-md">
        {current ? (
          <PromptForm
            key={current.id}
            prompt={current.prompt}
            context={current.activityId ? owners.get(current.activityId) : undefined}
            onAnswer={(answer) => respond(current, answer)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function PromptForm({
  prompt,
  context,
  onAnswer,
}: {
  prompt: string;
  context?: string;
  onAnswer: (answer: string | null) => void;
}) {
  useTranslation();
  const [value, setValue] = useState("");
  const confirm = YES_NO.test(prompt);
  const secret = SECRET.test(prompt);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onAnswer(value);
      }}
    >
      <DialogHeader>
        <DialogTitle>{confirm ? t("desktop.askpassDialog.confirm_connection") : t("desktop.askpassDialog.authentication_required")}</DialogTitle>
        <DialogDescription>{context ?? t("desktop.askpassDialog.git_is_asking_for_input")}</DialogDescription>
      </DialogHeader>
      <p className="mt-3 whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">
        {prompt}
      </p>
      {confirm ? (
        <DialogFooter className="mt-4">
          <Button type="button" variant="outline" onClick={() => onAnswer("no")}>
            {t("desktop.askpassDialog.no")}</Button>
          <Button type="button" onClick={() => onAnswer("yes")}>
            {t("desktop.askpassDialog.yes")}</Button>
        </DialogFooter>
      ) : (
        <>
          <Input
            className="mt-3"
            type={secret ? "password" : "text"}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            aria-label={prompt}
          />
          <DialogFooter className="mt-4">
            <Button type="button" variant="outline" onClick={() => onAnswer(null)}>
              {t("common.cancel")}</Button>
            <Button type="submit">{t("desktop.askpassDialog.continue")}</Button>
          </DialogFooter>
        </>
      )}
    </form>
  );
}
