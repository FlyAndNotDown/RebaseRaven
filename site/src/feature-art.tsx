import { useId, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArchiveIcon, ArrowRightIcon, ChevronsLeftRightIcon, Columns2Icon, GitBranchIcon, GitCommitHorizontalIcon, HistoryIcon, ImageIcon, MoonIcon, SunIcon } from "lucide-react";
import { DiffCode } from "@/components/diff-code";
import { Button } from "@/components/ui/button";
import { VcsIcon } from "@/components/vcs-icon";
import { demoFiles } from "./demo-data";
import { fileChangeIds, projectDemoDiff } from "./demo-model";
import { Trace } from "./trace";
import { TechnologyMark } from "./technology-mark";
import { useSiteTheme } from "./theme";
import { useArtMotion } from "./use-art-motion";

const specimen = demoFiles.find(file => file.id === "navigation")!;
const specimenDiff = projectDemoDiff(specimen, new Set(), new Set(fileChangeIds(specimen))).diff;

function Artwork({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <svg xmlns="http://www.w3.org/2000/svg" className={`story-svg ${className}`} width="680" height="460" viewBox="0 0 680 460" fill="none" xmlSpace="preserve" aria-hidden="true" focusable="false">{children}</svg>;
}

export function DesignScene() {
  const { t } = useTranslation();
  const { theme, setTheme } = useSiteTheme();
  const { ref, playing } = useArtMotion();
  return <div className="design-stage" ref={ref} data-playing={playing}>
    <div className="design-specimen">
      <div aria-hidden="true" inert translate="no" className="design-specimen-content">
        <div className="design-specimen-title"><span className="design-window-dots"><i /><i /><i /></span><VcsIcon vcs="git" /><span>atlas</span><span className="design-title-branch">main</span></div>
        <div className="design-specimen-body"><div className="design-specimen-sidebar"><GitCommitHorizontalIcon /><HistoryIcon /><ArchiveIcon /><GitBranchIcon /></div><div className="design-specimen-code"><div className="design-file-heading"><span className="design-file-status">M</span><span>{specimen.path}</span><Columns2Icon /></div><DiffCode diff={specimenDiff} /></div></div>
      </div>
      <div className="design-specimen-controls site-art-controls"><span>{t("story.design.theme")}</span><div role="group" aria-label={t("story.design.theme")}><Button type="button" size="sm" variant={theme === "light" ? "secondary" : "ghost"} aria-pressed={theme === "light"} onClick={() => setTheme("light")}><SunIcon />{t("theme.light")}</Button><Button type="button" size="sm" variant={theme === "dark" ? "secondary" : "ghost"} aria-pressed={theme === "dark"} onClick={() => setTheme("dark")}><MoonIcon />{t("theme.dark")}</Button></div></div>
    </div>
  </div>;
}

const circuits = [
  { path: "M152 126H192Q200 126 200 134V204Q200 212 208 212H248", delay: 0, x: 76, y: 88 },
  { path: "M152 334H192Q200 334 200 326V256Q200 248 208 248H248", delay: .32, x: 76, y: 296 },
  { path: "M432 212H472Q480 212 480 204V134Q480 126 488 126H532", delay: 1.68, x: 532, y: 88 },
  { path: "M432 248H472Q480 248 480 256V326Q480 334 488 334H532", delay: 2, x: 532, y: 296 },
];

export function RustScene() {
  const { ref: architectureRef, playing } = useArtMotion();
  const id = useId();
  return <div className="architecture-stage" ref={architectureRef} data-playing={playing}>
    <Artwork className="architecture-art">
      <defs><linearGradient id={`${id}-chip`} x1="252" y1="156" x2="424" y2="306" gradientUnits="userSpaceOnUse"><stop stopColor="var(--art-metal-high)" /><stop offset=".5" stopColor="var(--art-metal-low)" /><stop offset="1" stopColor="var(--art-metal-mid)" /></linearGradient></defs>
      <g className="architecture-board"><path d="M78 62H220L250 92H602M78 398H220L250 368H602M114 62V88M570 62V88M114 374V398M570 374V398" /><path d="M192 56H202M192 404H202M478 56H488M478 404H488" /></g>
      {circuits.map(({ path, delay, x, y }) => <g key={path}>
        <path className="architecture-traces" d={path} />
        <Trace path={path} delay={delay} />
        <rect className="architecture-nodes" x={x} y={y} width="76" height="76" rx="14"
          style={{ animationDelay: `${delay + (x > 340 ? 1 : 0)}s` }} />
      </g>)}
      <rect x="248" y="148" width="184" height="164" rx="16" className="architecture-chip-base" />
      <rect x="254" y="154" width="172" height="152" rx="11" fill={`url(#${id}-chip)`} className="architecture-chip-face" />
      <rect x="264" y="164" width="152" height="132" rx="5" className="architecture-chip-inset" />
      <g className="architecture-core"><TechnologyMark name="rust" x="299" y="189" width="82" height="82" /></g>
      {[0,1,2,3,4,5,6].map(index => <g key={index} className="architecture-pins"><path d={`M238 ${176+index*18}H248M432 ${176+index*18}H442`} /></g>)}
      <TechnologyMark name="react" x="95" y="107" width="38" height="38" /><TechnologyMark name="tauri" x="96" y="316" width="36" height="36" /><VcsIcon vcs="git" x="553" y="109" width="34" height="34" /><VcsIcon vcs="perforce" x="552" y="316" width="36" height="36" />
    </Artwork>
  </div>;
}

function Pine({ x, y, height }: { x: number; y: number; height: number }) {
  return <g transform={`translate(${x} ${y}) scale(${height / 100})`}>
    <path d="M-9 -4 44 -23 57 -18 7 3Z" fill="var(--art-ground-shadow)" />
    <path d="M0 0V-24" stroke="var(--art-tree-trunk)" strokeWidth="6" />
    {[0, 1, 2].map(tier => <g key={tier} transform={`translate(0 ${-tier * 22}) scale(${1 - tier * .14})`}>
      <path d="M0 -77 29 -23 0 -11 -29 -23Z" fill="var(--art-tree-right)" stroke="var(--art-tree-edge)" />
      <path d="M0 -77V-11L-29 -23Z" fill="var(--art-tree-left)" />
      <path d="M-29 -23 0 -11 29 -23" stroke="var(--art-tree-edge)" />
    </g>)}
  </g>;
}

function Cabin() {
  return <g>
    <path d="m299 179 92 43 80-38-93-39Z" fill="var(--art-ground-shadow)" />
    <path d="M290 185V137L330 99 370 137V223Z" fill="var(--art-stone-left)" stroke="var(--art-stone-edge)" />
    <path d="M370 223V137L433 107V193Z" fill="var(--art-stone-right)" />
    <path d="m330 89 69-31 47 55-72 34Z" fill="var(--art-stone-top)" stroke="var(--art-stone-edge)" />
    <path d="m280 137 50-48 44 58 72-34v9l-73 34-44-57-49 47Z" fill="var(--art-stone-edge)" />
    <path d="M321 200V166L339 175V209Z" fill="var(--art-ground-low)" />
    <path d="M348 170V156L359 161V175ZM385 188V168L400 161V181ZM406 178V158L421 151V171Z" fill="#f1c988" />
  </g>;
}

const grove = [[332,119,80], [272,142,100], [216,174,74], [174,218,58], [447,243,72], [491,217,86]];
const saplings = [[235,210,81], [195,234,49], [270,253,60], [397,266,54], [527,217,64], [470,249,47]];

function ForestImage({ revision }: {revision: "before" | "after"}) {
  const id = useId();
  return <svg viewBox="0 0 680 340" width="680" height="340" fill="none" aria-hidden="true" className="forest-image">
    <defs><linearGradient id={`${id}-ground`} x1="178" y1="108" x2="508" y2="292" gradientUnits="userSpaceOnUse"><stop stopColor="var(--art-ground-high)" /><stop offset="1" stopColor="var(--art-ground-low)" /></linearGradient></defs>
    <ellipse cx="342" cy="282" rx="248" ry="24" fill="var(--art-ground-shadow)" />
    <path d="m64 202 276 126 276-118v12L340 340 64 214Z" fill="var(--art-ground-edge)" />
    <path d="m340 76 276 134-276 118L64 202Z" fill={`url(#${id}-ground)`} stroke="var(--art-ground-line)" />
    <g className="forest-grid">{[1,2,3,4,5].map(n => <g key={n}><path d={`M${340-n*46} ${76+n*21}L${616-n*46} ${210+n*19.7}`} /><path d={`M${340+n*46} ${76+n*22.3}L${64+n*46} ${202+n*21}`} /></g>)}</g>
    {revision === "after" && <path d="M206 267C248 236 332 268 337 238Q339 222 321 201L339 209Q402 258 305 267Q254 270 240 282Z" fill="var(--art-path)" />}
    {grove.map(([x,y,h]) => <Pine key={x} x={x} y={y} height={h} />)}
    <Cabin />
    {revision === "after" && saplings.map(([x,y,h]) => <Pine key={x} x={x} y={y} height={h} />)}
    <path d="m340 76 276 134-276 118L64 202Z" stroke="var(--art-ground-line)" />
  </svg>;
}

export function GamesScene() {
  const { t, i18n } = useTranslation();
  const { ref, playing } = useArtMotion();
  const divider = useRef<HTMLDivElement>(null);
  const [interacted, setInteracted] = useState(false);
  const [position, setPosition] = useState(50);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const format = new Intl.NumberFormat(i18n.resolvedLanguage ?? "en");

  function takeControl() {
    if (interacted) return;
    const element = divider.current;
    if (element?.parentElement) {
      const { left, width } = element.parentElement.getBoundingClientRect();
      if (width) setPosition(Math.round((element.getBoundingClientRect().left - left) / width * 100));
    }
    setInteracted(true);
  }

  function choosePosition(value: number) {
    setInteracted(true);
    setPosition(value);
  }

  function followPointer(event: PointerEvent<HTMLInputElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    choosePosition(Math.round(Math.max(0, Math.min(100, (event.clientX - left) / width * 100))));
  }

  function startComparison(event: PointerEvent<HTMLInputElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    setKeyboardFocus(false);
    event.currentTarget.setPointerCapture(event.pointerId);
    followPointer(event);
  }

  function moveComparison(event: PointerEvent<HTMLInputElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) followPointer(event);
  }

  function endComparison(event: PointerEvent<HTMLInputElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    followPointer(event);
    event.currentTarget.releasePointerCapture(event.pointerId);
  }

  return <div className="asset-stage" ref={ref} data-playing={playing && !interacted}
    onFocusCapture={takeControl} onPointerDownCapture={() => setKeyboardFocus(false)}>
    <div className="asset-review">
      <div className="asset-review-heading">
        <ImageIcon aria-hidden="true" /><span translate="no">Textures/Forest.png</span><span className="asset-modified">M</span>
      </div>
      <div className="asset-image-stage" data-keyboard-focus={keyboardFocus}>
        <div className="asset-image-content" style={{ "--reveal": `${position}%` } as CSSProperties}
          role="img" aria-label={t("story.games.imageDescription")}>
          <div className="asset-image-layer"><ForestImage revision="before" /></div>
          <div className="asset-image-layer" style={{ clipPath: "inset(0 0 0 var(--reveal))" }}><ForestImage revision="after" /></div>
          {position > 0 && <span className="asset-revision-tag asset-revision-before" translate="no" aria-hidden="true">CL #41</span>}
          {position < 100 && <span className="asset-revision-tag asset-revision-after" translate="no" aria-hidden="true">CL #42</span>}
          <div className="asset-comparison-divider" ref={divider} style={{ left: "var(--reveal)" }} aria-hidden="true">
            <span><ChevronsLeftRightIcon /></span>
          </div>
        </div>
        <input type="range" name="asset-revision-comparison" autoComplete="off" min="0" max="100" value={position}
          aria-label={t("story.games.swipe")}
          aria-valuetext={t("story.games.swipePosition", { before: format.format(position), after: format.format(100 - position) })}
          className="asset-comparison-input site-art-controls"
          onFocus={event => setKeyboardFocus(event.currentTarget.matches(":focus-visible"))}
          onBlur={() => setKeyboardFocus(false)} onKeyDown={() => setKeyboardFocus(true)}
          onPointerDown={startComparison} onPointerMove={moveComparison} onPointerUp={endComparison}
          onChange={event => choosePosition(Number(event.target.value))} />
      </div>
      <div className="asset-review-controls site-art-controls">
        <span className="asset-review-provider"><VcsIcon vcs="perforce" /><span>{t("story.games.revisions")}</span></span>
        <div role="group" aria-label={t("story.games.revisions")}>
          <Button type="button" size="sm" variant={position === 100 ? "secondary" : "ghost"} onClick={() => choosePosition(100)}>{t("story.games.before")}</Button>
          <ArrowRightIcon aria-hidden="true" />
          <Button type="button" size="sm" variant={position === 0 ? "secondary" : "ghost"} onClick={() => choosePosition(0)}>{t("story.games.after")}</Button>
        </div>
      </div>
    </div>
  </div>;
}
