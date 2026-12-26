import { useCallback } from "react";
import { ChevronDownIcon } from "lucide-react";
import { useTranslation } from "@/i18n";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { p4DisplayError } from "@/lib/p4-operation-preview";
import { useP4Pick } from "@/state/p4-context";
import { useReadRequest } from "@/state/use-read-request";
import type { P4SpecPage } from "@/types/p4-specs";

interface BranchSelectProps {
  value: string;
  onChange: (name: string) => void;
  query: string;
  onQueryChange: (query: string) => void;
  disabled: boolean;
}

function BranchChoices({ page, onChange }: { page: P4SpecPage; onChange: (name: string) => void }) {
  const { t } = useTranslation();
  if (!page.items.length) return <p className="p-3 text-xs text-muted-foreground">{t("p4.specs.noMatches")}</p>;
  return <>
    {page.items.map(item => <DropdownMenuItem key={item.name} onClick={() => onChange(item.name)}>
      <span className="truncate font-mono text-xs">{item.name}</span>
    </DropdownMenuItem>)}
    {page.truncated && <p className="p-3 text-xs text-muted-foreground">{t("p4.specs.listLimit")}</p>}
  </>;
}

export function P4BranchSelect({ value, onChange, query, onQueryChange, disabled }: BranchSelectProps) {
  const { t } = useTranslation();
  const { specs } = useP4Pick(["specs"]);
  const search = useCallback(() => specs.list("branch", query, ""), [specs, query]);
  const { result } = useReadRequest(search, 200);
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant="outline" disabled={disabled} className="w-full justify-between font-mono text-xs" aria-label={t("p4.integration.mapping")}>
        <span className="truncate">{value || t("p4.integration.chooseMapping")}</span>
        <ChevronDownIcon />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width)" align="start">
      <div className="p-1" onKeyDown={event => event.stopPropagation()}>
        <Input aria-label={t("p4.specs.filter")} placeholder={t("p4.specs.filter")}
          value={query} onChange={event => onQueryChange(event.target.value)} className="h-7 font-mono text-xs" />
      </div>
      <div className="max-h-48 overflow-auto">
        {!result ? <p className="p-3 text-xs text-muted-foreground">{t("p4.loading")}</p>
          : result.status === "error" ? <p className="p-3 text-xs text-destructive">{p4DisplayError(result.error)}</p>
          : <BranchChoices page={result.value} onChange={onChange} />}
      </div>
    </DropdownMenuContent>
  </DropdownMenu>;
}
