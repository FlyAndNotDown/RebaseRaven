import { t, useTranslation } from "@/i18n";
import { useEffect, useMemo, useState } from "react";
import { usePathPicker } from "@/state/use-path-picker";
import { FolderOpenIcon, Loader2Icon } from "lucide-react";
import { ActivityProgress } from "@/components/activity-progress";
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
import { errorMessage } from "@/lib/git";
import { createLatestRequest } from "@/lib/async-scope";
import { p4Api } from "@/lib/p4";
import type { P4Auth, P4CreateRequest, P4DepotEntry, P4StreamOption } from "@/types/p4";
import { PathLabel } from "@/components/path-label";
import { useActivities } from "@/state/git-context";

interface CreateClientDialogProps {
  activityId: string | null;
  open: boolean;
  auth: P4Auth;
  cloning: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (request: P4CreateRequest) => Promise<void>;
}

export function CreateClientDialog(props: CreateClientDialogProps) {

  return <Dialog open={props.open} onOpenChange={(next) => !props.cloning && props.onOpenChange(next)}>
    <DialogContent className="sm:max-w-lg">
      {props.open ? <CreateClientForm {...props} /> : null}
    </DialogContent>
  </Dialog>;
}

function CreateClientForm({ auth, activityId, cloning, onOpenChange, onCreate }: CreateClientDialogProps) {
  const activity = useActivities().find(item => item.id === activityId);
  const pickPath = usePathPicker();
  useTranslation();
  const [client, setClient] = useState("");
  const [mapping, setMapping] = useState<"stream" | "depot">("stream");
  const [stream, setStream] = useState("");
  const [streamQuery, setStreamQuery] = useState("");
  const [depotPath, setDepotPath] = useState("");
  const [depotOpen, setDepotOpen] = useState(false);
  const [root, setRoot] = useState("");
  const [retry, setRetry] = useState(0);
  const [request] = useState(createLatestRequest);
  const { port, user, password, charset } = auth;
  const scope = useMemo(() => ({ auth: { port, user, password, charset }, retry }), [port, user, password, charset, retry]);
  const [streamResult, setStreamResult] = useState<{ scope: typeof scope; streams: P4StreamOption[] | null; error: string | null } | null>(null);
  useEffect(() => {
    return request.run(() => p4Api.listStreams(scope.auth),
      (streams) => setStreamResult({ scope, streams, error: null }),
      (error) => setStreamResult({ scope, streams: null, error: errorMessage(error) }));
  }, [request, scope]);
  const currentStreams = streamResult?.scope === scope ? streamResult : null;
  const streams = currentStreams?.streams ?? null;
  const target = mapping === "stream" ? stream.trim() : depotPath.trim();
  const canCreate = isClientName(client) && isDepotPath(target) && isAbsolutePath(root) && !cloning;
  const query = streamQuery.trim().toLowerCase();
  const visibleStreams = useMemo(() => {
    const matches: P4StreamOption[] = [];
    for (const item of streams ?? []) {
      if (!query || item.path.toLowerCase().includes(query)) matches.push(item);
      if (matches.length === 80) break;
    }
    return matches;
  }, [streams, query]);

  async function browse() {
    const selected = await pickPath("folder", { title: t("desktop.cloneRepositoryDialog.choose_workspace_root") });
    if (selected) setRoot(selected);
  }

  return (
    <>
        <DialogHeader>
          <DialogTitle>{t("desktop.cloneRepositoryDialog.create_client")}</DialogTitle>
          <DialogDescription>{t("desktop.cloneRepositoryDialog.creates_a_client_syncs_it_and_opens_the")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-2">
            <Label htmlFor="new-p4-client">{t("desktop.cloneRepositoryDialog.client_name")}</Label>
            <Input
              id="new-p4-client"
              className="font-mono"
              autoFocus
              disabled={cloning}
              value={client}
              onChange={(event) => setClient(event.target.value)}
              placeholder="user_workspace"
            />
          </div>
          <div className="grid gap-2">
            <div className="flex gap-3 text-sm">
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={mapping === "stream"} disabled={cloning} onChange={() => setMapping("stream")} />
                {t("desktop.cloneRepositoryDialog.stream")}</label>
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={mapping === "depot"} disabled={cloning} onChange={() => setMapping("depot")} />
                {t("desktop.cloneRepositoryDialog.depot_path")}</label>
            </div>
            {mapping === "stream" ? (
              <div className="grid min-w-0 grid-cols-1 gap-2">
                <Input
                  className="font-mono"
                  disabled={cloning}
                  value={streamQuery}
                  onChange={(event) => setStreamQuery(event.target.value)}
                  placeholder={streams ? t("desktop.cloneRepositoryDialog.filter_streams") : t("desktop.cloneRepositoryDialog.loading_streams")}
                />
                <div className="max-h-40 overflow-auto rounded-md border">
                  {currentStreams?.error ? (
                    <div role="alert" className="grid gap-2 px-3 py-2 text-xs text-destructive"><p className="break-words">{currentStreams.error}</p><Button variant="outline" size="xs" className="w-fit" onClick={() => setRetry((value) => value + 1)}>{t("common.retry")}</Button></div>
                  ) : streams === null ? (
                    <p role="status" className="px-3 py-2 text-xs text-muted-foreground">{t("desktop.cloneRepositoryDialog.loading_streams_2")}</p>
                  ) : visibleStreams.length === 0 ? (
                    <p className="px-3 py-2 text-xs text-muted-foreground">{t("desktop.cloneRepositoryDialog.no_matching_streams")}</p>
                  ) : (
                    visibleStreams.map((item) => (
                      <button
                        key={item.path}
                        type="button"
                        className={`flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-xs hover:bg-muted/70 ${stream === item.path ? "bg-muted" : ""}`}
                        onClick={() => setStream(item.path)}
                      >
                        <PathLabel path={item.path} className="flex-1" />
                        {item.kind ? <span className="shrink-0 text-muted-foreground">{item.kind}</span> : null}
                      </button>
                    ))
                  )}
                </div>
              </div>
            ) : (
              <Button type="button" variant="outline" className="justify-start font-mono font-normal" disabled={cloning} onClick={() => setDepotOpen(true)}>
                <span className="truncate">{depotPath || t("desktop.cloneRepositoryDialog.choose_depot_path")}</span>
              </Button>
            )}
          </div>
          <div className="grid min-w-0 gap-2">
            <Label htmlFor="new-p4-root">{t("desktop.cloneRepositoryDialog.local_root")}</Label>
            <div className="flex min-w-0 gap-2">
              <Input
                id="new-p4-root"
                className="min-w-0 font-mono"
                disabled={cloning}
                value={root}
                onChange={(event) => setRoot(event.target.value)}
                placeholder="C:\work\client"
              />
              <Button type="button" variant="outline" disabled={cloning} onClick={() => void browse()}>
                <FolderOpenIcon data-icon="inline-start" />
                {t("desktop.cloneRepositoryDialog.browse")}</Button>
            </div>
          </div>
        </div>
        {activity ? <ActivityProgress activity={activity} /> : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={cloning} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}</Button>
          <Button
            type="button"
            disabled={!canCreate}
            onClick={() =>
              void onCreate({
                ...auth,
                client: client.trim(),
                root: root.trim(),
                stream: mapping === "stream" ? stream.trim() : "",
                depotPath: mapping === "depot" ? depotPath.trim() : "",
              })
            }
          >
            {cloning ? <Loader2Icon className="animate-spin" /> : null}
            {t("common.create")}</Button>
        </DialogFooter>
        <DepotPicker
          open={depotOpen}
          auth={auth}
          onOpenChange={setDepotOpen}
          onPick={(path) => {
            setDepotPath(path);
            setDepotOpen(false);
          }}
        />
    </>
  );
}

function DepotPicker({ open: isOpen, auth, onOpenChange, onPick }: {
  open: boolean;
  auth: P4Auth;
  onOpenChange: (open: boolean) => void;
  onPick: (path: string) => void;
}) {

  return <Dialog open={isOpen} onOpenChange={onOpenChange}>
    <DialogContent className="sm:max-w-md">
      {isOpen ? <DepotPickerForm auth={auth} onClose={() => onOpenChange(false)} onPick={onPick} /> : null}
    </DialogContent>
  </Dialog>;
}

function DepotPickerForm({ auth, onClose, onPick }: {
  auth: P4Auth;
  onClose: () => void;
  onPick: (path: string) => void;
}) {
  useTranslation();
  const [path, setPath] = useState("//");
  const [retry, setRetry] = useState(0);
  const [request] = useState(createLatestRequest);
  const { port, user, password, charset } = auth;
  const scope = useMemo(() => ({ auth: { port, user, password, charset }, path, retry }), [port, user, password, charset, path, retry]);
  const [result, setResult] = useState<{ scope: typeof scope; entries: P4DepotEntry[] | null; error: string | null } | null>(null);
  useEffect(() => request.run(
    () => p4Api.listDepotDirs(scope.auth, scope.path === "//" ? "" : scope.path),
    (entries) => setResult({ scope, entries, error: null }),
    (error) => setResult({ scope, entries: null, error: errorMessage(error) }),
  ), [request, scope]);
  const current = result?.scope === scope ? result : null;
  const parent = depotParent(path);

  return <>
    <DialogHeader>
      <DialogTitle>{t("desktop.cloneRepositoryDialog.depot_path")}</DialogTitle>
      <DialogDescription className="truncate font-mono">{path}</DialogDescription>
    </DialogHeader>
    <div className="max-h-72 overflow-auto rounded-md border">
      {parent ? <Button variant="ghost" className="w-full justify-start rounded-none font-mono font-normal" onClick={() => setPath(parent)}>..</Button> : null}
      {current?.error ? (
        <div role="alert" className="grid gap-2 px-3 py-2 text-xs text-destructive"><p className="break-words">{current.error}</p><Button variant="outline" size="xs" className="w-fit" onClick={() => setRetry((value) => value + 1)}>{t("common.retry")}</Button></div>
      ) : current?.entries === undefined || current.entries === null ? (
        <p role="status" className="px-3 py-2 text-xs text-muted-foreground">{t("desktop.cloneRepositoryDialog.loading_depot_folders")}</p>
      ) : current.entries.length === 0 ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">{t("desktop.cloneRepositoryDialog.no_subfolders")}</p>
      ) : current.entries.map((entry) => (
        <Button key={entry.path} variant="ghost" className="w-full justify-start rounded-none font-mono text-xs font-normal" onClick={() => setPath(entry.path)}><span className="truncate">{entry.path}</span></Button>
      ))}
    </div>
    <DialogFooter>
      <Button variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
      <Button disabled={path === "//" || !current?.entries || Boolean(current.error)} onClick={() => onPick(path)}>{t("desktop.cloneRepositoryDialog.use_this_path")}</Button>
    </DialogFooter>
  </>;
}

function depotParent(path: string) {
  if (!path || path === "//") return null;
  const slash = path.lastIndexOf("/");
  if (slash <= 1) return "//";
  return path.slice(0, slash);
}

// Match valid_client_name and valid_depot_path in the native P4 parser.
function isClientName(name: string) {
  return /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(name.trim());
}

function isDepotPath(value: string) {
  return value.startsWith("//") && value.length > 2 && !/[\\?*#@"\p{Cc}]/u.test(value);
}

function isAbsolutePath(path: string) {
  const value = path.trim();
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("/") || value.startsWith("\\\\");
}
