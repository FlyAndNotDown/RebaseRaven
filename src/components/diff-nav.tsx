import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/tooltip";
import { t, useTranslation } from "@/i18n";
import { formatCombo } from "@/lib/shortcuts";
import { useShortcuts } from "@/state/use-shortcuts";

/** What a diff view offers for jumping between changes. */
export interface DiffNavigator {
  hasPrevious: boolean;
  hasNext: boolean;
  step: (delta: number) => void;
}

/** Window event that asks the visible diff to jump; sent by the keyboard shortcuts. */
export const DIFF_STEP_EVENT = "rebaseraven:diff-step";

interface NavContext {
  navigator: DiffNavigator | null;
  register: (navigator: DiffNavigator | null) => void;
}

const DiffNavContext = createContext<NavContext | null>(null);

/** Lets a diff toolbar find the diff view next to it. */
export function DiffNavScope({ children }: { children: ReactNode }) {
  const [navigator, register] = useState<DiffNavigator | null>(null);
  const value = useMemo(() => ({ navigator, register }), [navigator]);
  return <DiffNavContext.Provider value={value}>{children}</DiffNavContext.Provider>;
}

/** Called by the diff view to make itself navigable. */
export function useRegisterDiffNavigator(navigator: DiffNavigator | null) {
  const register = useContext(DiffNavContext)?.register;
  const { hasPrevious, hasNext, step } = navigator ?? { hasPrevious: false, hasNext: false, step: undefined };
  useEffect(() => {
    if (!register) return;
    register(step ? { hasPrevious, hasNext, step } : null);
    return () => register(null);
  }, [register, hasPrevious, hasNext, step]);
}

/** Previous and next change. Renders nothing when no diff view is registered. */
export function DiffNavButtons() {
  const navigator = useContext(DiffNavContext)?.navigator;
  return navigator ? <NavButtons navigator={navigator} /> : null;
}

function NavButtons({ navigator }: { navigator: DiffNavigator }) {
  useTranslation();
  const shortcuts = useShortcuts();
  const hint = (label: string, id: "previousDiff" | "nextDiff") => {
    const combo = shortcuts[id][0];
    return combo ? `${label} (${formatCombo(combo)})` : label;
  };
  const previous = t("git-files.previousChange");
  const next = t("git-files.nextChange");
  return <>
    <HoverTip label={hint(previous, "previousDiff")}><Button type="button" size="icon-xs" variant="ghost" aria-label={previous} disabled={!navigator.hasPrevious} onClick={() => navigator.step(-1)}><ChevronUpIcon /></Button></HoverTip>
    <HoverTip label={hint(next, "nextDiff")}><Button type="button" size="icon-xs" variant="ghost" aria-label={next} disabled={!navigator.hasNext} onClick={() => navigator.step(1)}><ChevronDownIcon /></Button></HoverTip>
  </>;
}
