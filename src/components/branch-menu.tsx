import { useMemo, useState } from "react";
import { CheckIcon, GitBranchIcon, GlobeIcon, PlusIcon } from "lucide-react";
import { useTranslation } from "@/i18n";
import { RepositoryRefButton } from "@/components/repository-toolbar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { HoverTip } from "@/components/ui/tooltip";
import { indexRemoteBranches, shortRemoteName } from "@/lib/branches";
import { useWindowedRows } from "@/lib/use-windowed-rows";
import { useGitPick } from "@/state/git-context";
import type { BranchInfo, RepoInfo } from "@/types/git";

export function BranchMenu({ repo }: { repo: RepoInfo }) {
  const { t } = useTranslation();
  const { ensureBranches } = useGitPick(["ensureBranches"]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const current = repo.isDetached
    ? (repo.headId?.slice(0, 7) ?? t("desktop.appHeader.detached"))
    : (repo.currentBranch ?? t("desktop.appHeader.unknown"));

  function changeOpen(next: boolean) {
    setOpen(next);
    if (next) void ensureBranches();
    else setQuery("");
  }

  return (
    <DropdownMenu open={open} onOpenChange={changeOpen}>
      <HoverTip label={current}>
        <DropdownMenuTrigger asChild>
          <RepositoryRefButton kind={repo.isDetached ? "commit" : "branch"}>{current}</RepositoryRefButton>
        </DropdownMenuTrigger>
      </HoverTip>
      <DropdownMenuContent className="w-80">
        <BranchOptions branchQuery={query} setBranchQuery={setQuery} close={() => changeOpen(false)} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Mount below the menu portal so a closed menu never enumerates the repository's branches.
function BranchOptions({ branchQuery, setBranchQuery, close }: {
  branchQuery: string;
  setBranchQuery: (value: string) => void;
  close: () => void;
}) {
  const { t } = useTranslation();
  const { snapshot, checkoutBranch, setOpenPanel } = useGitPick(["snapshot", "checkoutBranch", "setOpenPanel"]);
  const repo = snapshot?.repo;
  const local = snapshot?.branches.local ?? [];
  const remoteBranches = snapshot?.branches.remote;
  const remotes = snapshot?.remotes;
  const remote = useMemo(() => {
    const remoteNames = remotes?.map((item) => item.name) ?? [];
    return indexRemoteBranches(remoteBranches ?? [], remoteNames);
  }, [remoteBranches, remotes]);
  const query = branchQuery.trim().toLowerCase();
  const remoteGroups = useMemo(() => remote.groups(), [remote]);
  const filteredRemote = useMemo(() => remote.search(query, 80), [query, remote]);
  const filteredLocal = filterBranches(local, query);
  const createHint = repo?.headId ? undefined : t("desktop.appHeader.create_a_commit_first");

  return (
    <>
      <div className="px-1.5 pb-1.5" onPointerDown={(event) => event.stopPropagation()}>
        <Input
          value={branchQuery}
          onChange={(event) => setBranchQuery(event.target.value)}
          onKeyDown={(event) => event.stopPropagation()}
          placeholder={t("desktop.appHeader.filter_branches")}
          className="h-7"
        />
      </div>
      <DropdownMenuLabel>{t("desktop.appHeader.local_branches")}</DropdownMenuLabel>
      {filteredLocal.map((branch) => (
        <DropdownMenuItem
          key={`local:${branch.name}`}
          disabled={branch.isHead}
          onClick={() => void checkoutBranch(branch.fullRef)}
        >
          <span className="min-w-4">
            {branch.isHead ? <CheckIcon className="size-3.5" /> : <GitBranchIcon className="size-3.5" />}
          </span>
          <span className="truncate font-mono">{branch.name}</span>
        </DropdownMenuItem>
      ))}
      {remote.items.length > 0 ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t("desktop.appHeader.remote_branches")}</DropdownMenuLabel>
          {query
            ? filteredRemote.map((branch) => (
                <DropdownMenuItem
                  key={`remote:${branch.name}`}
                  onClick={() => void checkoutBranch(branch.fullRef)}
                >
                  <GitBranchIcon />
                  <span className="truncate font-mono text-muted-foreground">
                    {branch.name}
                  </span>
                </DropdownMenuItem>
              ))
            : remoteGroups.map(([remoteName, branches]) => (
                <DropdownMenuSub key={remoteName}>
                  <DropdownMenuSubTrigger>
                    <GlobeIcon />
                    <span className="truncate font-mono">{remoteName}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-80 p-0">
                    <VirtualBranchList
                      items={branches}
                      remoteName={remoteName}
                      onPick={(name) => {
                        close();
                        void checkoutBranch(name);
                      }}
                    />
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              ))}
        </>
      ) : null}
      <DropdownMenuSeparator />
      <HoverTip label={createHint}>
        <span className="block">
          <DropdownMenuItem disabled={!repo?.headId} aria-description={createHint} onClick={() => setOpenPanel("new-branch")}>
            <PlusIcon />
            {t("desktop.appHeader.new_branch")}
          </DropdownMenuItem>
        </span>
      </HoverTip>
    </>
  );
}

function filterBranches(items: BranchInfo[], needle: string) {
  return needle ? items.filter(branch => branch.name.toLowerCase().includes(needle)) : items;
}

function VirtualBranchList({
  items,
  remoteName,
  onPick,
}: {
  items: BranchInfo[];
  remoteName: string;
  onPick: (name: string) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const row = 36;
  const filtered = useMemo(() => filterBranches(items, query.trim().toLowerCase()), [items, query]);
  const rows = useWindowedRows(filtered.length, row, 6);
  const height = Math.min(320, Math.max(filtered.length === 0 ? 48 : row, filtered.length * row));

  return (
    <div className="flex flex-col">
      <div className="border-b px-2 py-2" onPointerDown={(event) => event.stopPropagation()}>
        <Input
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            rows.viewport?.scrollTo({ top: 0 });
          }}
          onKeyDown={(event) => event.stopPropagation()}
          placeholder={t("desktop.appHeader.filter_branches")}
          className="h-7"
        />
      </div>
      <ScrollArea viewportRef={rows.viewportRef} style={{ height }}>
        {filtered.length === 0 ? (
          <div className="flex h-full items-center justify-center px-3 text-xs text-muted-foreground">
            {t("desktop.appHeader.no_matching_branches")}</div>
        ) : (
          <div>
            <div style={{ height: rows.before }} />
            {filtered.slice(rows.start, rows.end).map((branch) => (
              <button
                key={branch.name}
                type="button"
                className="flex w-full min-w-0 items-center gap-2 px-3 text-left font-mono text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                style={{ height: row }}
                title={branch.name}
                onClick={() => onPick(branch.fullRef)}
              >
                <GitBranchIcon aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="truncate">{shortRemoteName(branch.name, remoteName)}</span>
              </button>
            ))}
            <div style={{ height: rows.after }} />
          </div>
        )}
      </ScrollArea>
    </div>
  );
}
