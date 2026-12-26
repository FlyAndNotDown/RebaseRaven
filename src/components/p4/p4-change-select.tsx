import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "@/i18n";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ownsChange } from "@/lib/p4";
import { useP4Pick } from "@/state/p4-context";

export function useP4ChangeTarget(initialTarget?: string) {
  const { selectedChange, pending, connection } = useP4Pick(["selectedChange", "pending", "connection"]);
  const [changeId, setChangeId] = useState(initialTarget ?? selectedChange);
  const availableChange = useMemo(() => !!connection && (changeId === "default" ||
    pending.some(change => change.id === changeId && ownsChange(change, connection))), [changeId, connection, pending]);
  return { changeId, setChangeId, availableChange };
}

type ChangeSelectProps = { value: string; onChange: (value: string) => void; disabled?: boolean };

function ChangeChoices({ value, onChange }: ChangeSelectProps) {
  const { t } = useTranslation();
  const { pending, connection } = useP4Pick(["pending", "connection"]);
  const ids = new Set(["default"]);
  for (const change of pending) {
    if (ownsChange(change, connection)) ids.add(change.id);
  }
  return [...ids].map(id => (
    <DropdownMenuItem key={id} onClick={() => onChange(id)}>
      <span className="min-w-4">{id === value ? <CheckIcon className="size-3.5" /> : null}</span>
      {id === "default" ? t("p4-operations.defaultChange") : id}
    </DropdownMenuItem>
  ));
}

export function P4ChangeSelect({ value, onChange, disabled }: ChangeSelectProps) {
  const { t } = useTranslation();
  return <DropdownMenu>
    <DropdownMenuTrigger asChild><Button variant="outline" disabled={disabled} aria-label={t("p4-operations.pendingChange")} className="justify-between font-mono text-xs"><span>{value === "default" ? t("p4-operations.defaultChange") : value}</span><ChevronDownIcon /></Button></DropdownMenuTrigger>
    <DropdownMenuContent className="max-h-60 min-w-52 overflow-auto">
      <ChangeChoices value={value} onChange={onChange} />
    </DropdownMenuContent>
  </DropdownMenu>;
}
