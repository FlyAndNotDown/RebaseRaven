import { useTranslation } from "react-i18next";
import { useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore, type Ref } from "react";
import { Maximize2Icon, MenuIcon, Minimize2Icon, MinusIcon, RotateCcwIcon, SquareIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { VcsIcon } from "@/components/vcs-icon";
import { desktopPlatform } from "@/lib/desktop-platform";
import { GitDemo } from "./demo-git";

type PerforceDemoComponent = typeof import("./demo-perforce").PerforceDemo;

const subscribePlatform = () => () => {};
const serverPlatform = () => "macos" as const;

export type Repository = "git" | "perforce";
export type PreviewHandle = { open: (repository?: Repository) => void };

export function WorkspacePreview({ ref }: { ref?: Ref<PreviewHandle> }) {
  const { t } = useTranslation();
  const platform = useSyncExternalStore(subscribePlatform, desktopPlatform, serverPlatform);
  const [repository, setRepository] = useState("git");
  const zoomButton = useRef<HTMLButtonElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const compact = width > 0 && width < 960;
  const overview = compact && !expanded;
  const [generation, setGeneration] = useState(0);
  const [notice, setNotice] = useState("");
  const [perforceRequested, setPerforceRequested] = useState(false);
  const [perforceAttempt, setPerforceAttempt] = useState(0);
  const [PerforceDemo, setPerforceDemo] = useState<PerforceDemoComponent | null>(null);
  const [perforceFailed, setPerforceFailed] = useState(false);

  useEffect(() => {
    if (!perforceRequested) return;
    let current = true;
    void import("./demo-perforce").then(({ PerforceDemo: Demo }) => {
      if (current) setPerforceDemo(() => Demo);
    }, () => {
      if (current) setPerforceFailed(true);
    });
    return () => { current = false; };
  }, [perforceRequested, perforceAttempt]);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(viewport.current!);
    return () => observer.disconnect();
  }, []);

  function fit() {
    setExpanded(false);
    requestAnimationFrame(() => {
      zoomButton.current?.focus({ preventScroll: true });
      viewport.current?.scrollIntoView({ block: "center" });
    });
  }

  function selectRepository(value: string) {
    setRepository(value);
    if (value === "perforce") setPerforceRequested(true);
    setNotice("");
  }

  function open(value?: Repository) {
    if (value) selectRepository(value);
    setExpanded(true);
    const node = viewport.current;
    if (node) {
      node.scrollLeft = 0;
      node.focus({ preventScroll: true });
    }
  }

  useImperativeHandle(ref, () => ({ open }));

  function reset() {
    setGeneration((current) => current + 1);
    setNotice(t("demo.resetNotice"));
  }

  return (
    <>
      <div className="demo-frame">
        <div className="demo-viewport" ref={viewport} tabIndex={overview ? -1 : 0} role="region" aria-label={t("demo.viewport")}>
          {overview && <button type="button" ref={zoomButton} className="demo-zoom" onClick={() => open()} aria-label={t("demo.expand")}><Maximize2Icon /></button>}
          <Tabs value={repository} onValueChange={selectRepository} className="workspace-preview" data-platform={platform}
            inert={overview} style={overview ? { width: 1160, zoom: width / 1160 } : undefined}>
            {platform === "linux" ? <div className="demo-system-frame" aria-hidden="true">RebaseRaven</div> : null}
            <div className="demo-titlebar">
              {platform === "macos" ? <span className="demo-traffic-lights" aria-hidden="true"><i /><i /><i /></span> : null}
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" className="demo-options" aria-label={t("demo.menu")}><MenuIcon /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="start"><DropdownMenuItem onSelect={reset}><RotateCcwIcon />{t("demo.reset")}</DropdownMenuItem></DropdownMenuContent>
              </DropdownMenu>
              <TabsList aria-label={t("demo.repositories")} className="demo-repository-tabs">
                <TabsTrigger value="git"><VcsIcon vcs="git" /><span>atlas</span></TabsTrigger>
                <TabsTrigger value="perforce"><VcsIcon vcs="perforce" /><span>studio</span></TabsTrigger>
              </TabsList>
              {platform === "windows" ? <span className="demo-window-controls" aria-hidden="true"><MinusIcon /><SquareIcon /><XIcon /></span> : null}
            </div>
            <TabsContent forceMount hidden={repository !== "git"} value="git" className="demo-repository-panel"><GitDemo key={`git-${generation}`} onNotice={setNotice} /></TabsContent>
            <TabsContent forceMount hidden={repository !== "perforce"} value="perforce" className="demo-repository-panel">
              {PerforceDemo ? <PerforceDemo key={`p4-${generation}`} onNotice={setNotice} /> : perforceRequested ? <div className="demo-load-state" role={perforceFailed ? "alert" : "status"}>
                <p>{t(perforceFailed ? "demo.loadPerforceFailed" : "demo.loadingPerforce")}</p>
                {perforceFailed ? <Button size="sm" variant="outline" onClick={() => { setPerforceFailed(false); setPerforceAttempt((current) => current + 1); }}>{t("demo.retryPerforce")}</Button> : null}
              </div> : null}
            </TabsContent>
          </Tabs>
        </div>
      </div>
      <div className="site-demo-help">
        <p className="sr-only" role="status" aria-live="polite">{notice}</p>
        {compact && expanded && <Button size="sm" variant="ghost" onClick={fit}><Minimize2Icon />{t("demo.fit")}</Button>}
        {!overview && <Button size="sm" variant="ghost" onClick={reset}><RotateCcwIcon />{t("demo.reset")}</Button>}
      </div>
    </>
  );
}
