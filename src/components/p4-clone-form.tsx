import type { CloneFormProps } from "./clone-repository-dialog";
import { CreateClientDialog } from "./create-p4-client-dialog";
import { useWorkspaceNavigation } from "@/state/workspace-navigation";
import { errorCode } from "@/lib/native-error";
import { t, useTranslation } from "@/i18n";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { CheckIcon, ChevronDownIcon, FolderTreeIcon, Loader2Icon, PlugIcon, PlusIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/git";
import { createExclusiveAction, createLatestRequest } from "@/lib/async-scope";
import { p4Api } from "@/lib/p4";
import type { P4ClientOption, P4CreateRequest } from "@/types/p4";
import { PathLabel } from "@/components/path-label";
import { useGitPick } from "@/state/git-context";
import { P4RememberLogin } from "./p4/p4-remember-login";
import { withConnectionLogin } from "@/state/p4-credentials";

function connectionError(error: unknown) {
  return errorCode(error) === "p4LoginRequired"
    ? t("desktop.cloneRepositoryDialog.enter_the_password_for_this_user_and_try")
    : errorMessage(error);
}

export function P4CloneForm({ cloning, setCloning, onOpenChange }: CloneFormProps) {
  useTranslation();
  const { openPath } = useWorkspaceNavigation();
  const { prefs, updatePrefs, beginActivity, endActivity } = useGitPick([
    "prefs",
    "updatePrefs",
    "beginActivity",
    "endActivity",
  ]);
  const [port, setPort] = useState(prefs.p4Port);
  const [user, setUser] = useState(prefs.p4User);
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [client, setClient] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [createActivityId, setCreateActivityId] = useState<string | null>(null);
  const credentials = useMemo(() => ({ port: port.trim(), user: user.trim(), password, charset: prefs.p4Charset }), [port, user, password, prefs.p4Charset]);
  const [checkResult, setCheckResult] = useState<{
    charset: string;
    status: "checking" | "success" | "error";
    clients: P4ClientOption[] | null;
    error: string | null;
  } | null>(null);
  const currentCheck = checkResult?.charset === credentials.charset ? checkResult : null;
  const checking = currentCheck?.status === "checking";
  const clients = currentCheck?.clients ?? null;
  const [connectionCheck] = useState(createLatestRequest);
  const checkingRequest = useRef(false);
  const cancelCheck = useRef<(() => void) | null>(null);
  const latestPrefs = useRef(prefs);
  const [mutation] = useState(createExclusiveAction);
  useLayoutEffect(() => () => {
    cancelCheck.current?.();
    checkingRequest.current = false;
  }, [credentials]);
  useLayoutEffect(() => { latestPrefs.current = prefs; }, [prefs]);

  function forgetCheck() {
    setCheckResult(null);
    setClient("");
  }

  function resetLogin() {
    setPassword("");
    setRemember(false);
    forgetCheck();
  }

  const selected = clients?.find((item) => item.name === client) ?? null;

  function check() {
    if (!credentials.port || !credentials.user || checkingRequest.current) return;
    checkingRequest.current = true;
    setClient("");
    setCheckResult({ charset: credentials.charset, status: "checking", clients: null, error: null });
    cancelCheck.current = connectionCheck.run(
      () => withConnectionLogin(credentials, remember, p4Api.checkConnection),
      (checked) => {
        checkingRequest.current = false;
        // Reuse the ticket for opening and creating clients.
        setPassword("");
        setRemember(false);
        setCheckResult({ charset: credentials.charset, status: "success", clients: checked.clients, error: null });
        void updatePrefs({ ...latestPrefs.current, p4Port: credentials.port, p4User: credentials.user })
          .catch((error: unknown) => toast.error(t("desktop.cloneRepositoryDialog.connection_preferences_not_saved", { message: errorMessage(error) })));
      },
      (error) => {
        checkingRequest.current = false;
        const detail = connectionError(error);
        setCheckResult({
          charset: credentials.charset,
          status: "error",
          clients: null,
          error: detail,
        });
        toast.error(detail);
      },
    );
  }

  const checkStatus = checking
    ? t("desktop.cloneRepositoryDialog.checking_connection")
    : currentCheck?.status === "success"
      ? t("desktop.cloneRepositoryDialog.connection_check_succeeded")
      : currentCheck?.status === "error"
        ? t("desktop.cloneRepositoryDialog.connection_check_failed")
        : "";

  async function openWorkspace(request?: P4CreateRequest) {
    const name = request?.client ?? selected?.name;
    if (!name || checking || cloning) return;
    await mutation.run(async () => {
      const label = request
        ? t("desktop.cloneRepositoryDialog.creating_workspace")
        : t("desktop.cloneRepositoryDialog.opening_workspace");
      const id = beginActivity(label, name);
      setCloning(true);
      if (request) setCreateActivityId(id);
      try {
        const root = request
          ? (await p4Api.createWorkspace(request, id)).root
          : await p4Api.prepareClient(credentials, name);
        await openPath(root, "perforce");
        if (request) setCreateOpen(false);
        onOpenChange(false);
      } catch (error) {
        toast.error(connectionError(error));
      } finally {
        endActivity(id);
        setCreateActivityId(null);
        setCloning(false);
      }
    });
  }

  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void openWorkspace();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("desktop.appMenu.open_remote_repository")}</DialogTitle>
          <DialogDescription>
            {t("desktop.cloneRepositoryDialog.check_the_server_then_open_one_of_that")}</DialogDescription>
        </DialogHeader>
        <div className="mt-3 grid min-w-0 gap-4">
          <div className="grid gap-2">
            <Label htmlFor="p4-port">{t("desktop.cloneRepositoryDialog.server")}</Label>
            <Input
              id="p4-port"
              className="font-mono"
              autoFocus
              disabled={cloning || checking}
              value={port}
              onChange={(event) => {
                setPort(event.target.value);
                resetLogin();
              }}
              placeholder="ssl:perforce.example.com:1666"
            />
          </div>
          <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-3">
            <div className="grid gap-2">
              <Label htmlFor="p4-user">{t("desktop.cloneRepositoryDialog.user")}</Label>
              <Input
                id="p4-user"
                className="font-mono"
                disabled={cloning || checking}
                value={user}
                onChange={(event) => {
                  setUser(event.target.value);
                  resetLogin();
                }}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="p4-password">{t("desktop.cloneRepositoryDialog.password")}</Label>
              <Input
                id="p4-password"
                type="password"
                autoComplete="off"
                disabled={cloning || checking}
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (!event.target.value) setRemember(false);
                  forgetCheck();
                }}
                placeholder={t("desktop.cloneRepositoryDialog.optional")}
              />
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={cloning || checking || !port.trim() || !user.trim()}
              aria-busy={checking}
              aria-label={checkStatus ? `${t("desktop.cloneRepositoryDialog.check_connection")}: ${checkStatus}` : undefined}
              title={currentCheck?.error || checkStatus || undefined}
              onClick={check}
            >
              <span aria-hidden="true" className="inline-flex size-4 shrink-0 items-center justify-center">
                {checking ? <Loader2Icon className="size-4 animate-spin motion-reduce:animate-none" />
                  : currentCheck?.status === "success" ? <CheckIcon className="size-4" />
                    : currentCheck?.status === "error" ? <XIcon className="size-4 text-destructive" /> : <PlugIcon className="size-4" />}
              </span>
              {t("desktop.cloneRepositoryDialog.check_connection")}</Button>
          </div>
          <P4RememberLogin account={credentials} checked={remember} onChange={setRemember} disabled={cloning || checking || !password} />
          <span role="status" className="sr-only">{checkStatus}</span>
          <div className="grid gap-2">
            <Label>{t("desktop.cloneRepositoryDialog.client")}</Label>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  disabled={cloning || !clients}
                  className="justify-between font-normal"
                >
                  <span className="min-w-0 truncate font-mono">
                    {selected ? selected.name : clients ? t("desktop.cloneRepositoryDialog.select_a_client") : t("desktop.cloneRepositoryDialog.check_the_connection_first")}
                  </span>
                  <ChevronDownIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-80 w-(--radix-dropdown-menu-trigger-width)">
                {(clients ?? []).map((item) => (
                  <DropdownMenuItem key={item.name} onClick={() => setClient(item.name)}>
                    <FolderTreeIcon />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-mono">{item.name}</span>
                      {item.stream ? <PathLabel path={item.stream} className="text-[11px] text-muted-foreground" />
                        : <span className="truncate font-mono text-[11px] text-muted-foreground" title={item.root}>{item.root}</span>}
                    </span>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setCreateOpen(true)}><PlusIcon />{t("common.create")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <DialogFooter className="mt-4">
          <Button type="button" variant="outline" disabled={cloning} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}</Button>
          <Button type="submit" disabled={!selected || cloning}>
            {cloning ? <Loader2Icon className="animate-spin" /> : null}
            {t("common.open")}</Button>
        </DialogFooter>
      </form>
      <CreateClientDialog
        open={createOpen}
        activityId={createActivityId}
        auth={credentials}
        cloning={cloning}
        onOpenChange={setCreateOpen}
        onCreate={openWorkspace}
      />
    </>
  );
}
