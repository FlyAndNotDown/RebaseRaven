import { useTranslation } from "react-i18next";
import { ArrowUpIcon, ArrowUpRightIcon, BoxIcon, FileCode2Icon, GitBranchIcon, GitCommitHorizontalIcon, GitMergeIcon, HistoryIcon, ImageIcon, MonitorIcon } from "lucide-react";
import { GitHubMark } from "@/components/github-mark";
import { VcsIcon } from "@/components/vcs-icon";
import { DesignScene, GamesScene, RustScene } from "./feature-art";
import { REPOSITORY_URL } from "./release-downloads";
import { Trace } from "./trace";
import { useArtMotion } from "./use-art-motion";
import type { Repository } from "./workspace-preview";

const workflows = [
  { id: "git", name: "Git", items: [[GitCommitHorizontalIcon, "gitReview"], [HistoryIcon, "gitBranch"], [GitBranchIcon, "gitRebase"]] },
  { id: "perforce", name: "Perforce", items: [[FileCode2Icon, "p4Changes"], [BoxIcon, "p4Shelves"], [GitMergeIcon, "p4Resolve"]] },
] as const;

const rail = "M0 68H480";
const branch = "C136 68 141 30 176 30H302C337 30 341 68 376 68";

function RevisionGraph({ vcs }: { vcs: Repository }) {
  const { ref, playing } = useArtMotion();
  const git = vcs === "git";
  const commits = git ? [[30,68],[106,68],[176,30],[237,68],[302,30],[376,68],[447,68]]
    : [[30,68],[102,68],[196,68],[286,68],[376,68],[447,68]];
  // The leading edge travels 480 units in four seconds. Offset the two workflows.
  const delay = git ? 0 : .55;
  const arrival = (x: number) => delay + x / 120;

  return <div ref={ref} data-playing={playing} aria-hidden="true">
    <svg className="revision-graph" viewBox="0 0 480 106" fill="none">
      <path d={rail} stroke="currentColor" strokeWidth="2" />
      <Trace path={rail} delay={delay} />
      {git ? <>
        <path d={`M106 68${branch}`} stroke="var(--track)" strokeWidth="2" />
        <Trace path={`M0 68H106${branch}H480`} />
      </> : <g stroke="var(--track)" strokeWidth="1.5">
        {[102,196,286,376].map((x,i) => <g key={x} transform={`translate(${x} 37)`}>
          <path d="M0 8V29" strokeDasharray="3 3" />
          {Array.from({ length: [2,3,1,2][i] }, (_, n) =>
            <rect className="shelf-file" key={n} x="-13" y={-n * 6} width="26" height="8"
              rx="2" fill="var(--background)" style={{ animationDelay: `${arrival(x) - .7 + n * .1}s` }} />)}
        </g>)}
      </g>}
      {commits.map(([x,y]) => <g key={x} fill={y === 30 ? "var(--track)" : "currentColor"}>
        <circle cx={x} cy={y} r="8" /><circle cx={x} cy={y} r="5.5" fill="var(--background)" />
        <circle cx={x} cy={y} r="2.5" />
        <circle className="revision-pulse" cx={x} cy={y} r="7" fill="none" stroke="var(--track)"
          strokeWidth="2" style={{ animationDelay: `${arrival(x)}s` }} />
      </g>)}
    </svg>
  </div>;
}

const sourceTrail = "M0 14H108C161 14 167 55 222 55H440";

function SourceMark() {
  const { ref, playing } = useArtMotion();
  return <div className="source-mark" ref={ref} data-playing={playing} aria-hidden="true">
    <GitHubMark />
    {["left", "right"].map(side => <svg key={side} viewBox="0 0 440 110" fill="none">
      <path d={sourceTrail} stroke="currentColor" />
      <path d="M0 91H175C226 91 227 55 284 55" stroke="currentColor" />
      <Trace path={sourceTrail} />
      <circle cx="108" cy="14" r="4" fill="var(--background)" stroke="currentColor" />
      <circle cx="284" cy="55" r="4" fill="var(--background)" stroke="currentColor" />
    </svg>)}
  </div>;
}

export function FeatureStories({ onPreview }: { onPreview: (vcs: Repository) => void }) {
  const { t } = useTranslation();
  return <div id="workflows" className="site-wrap site-stories">
    <noscript><style>{".site-art-controls { display: none; }"}</style></noscript>
    <section className="story-workflows" aria-labelledby="story-review">
      <div className="story-intro">
        <h2 id="story-review">{t("story.review.title")}</h2>
        <p>{t("story.review.body")}</p>
      </div>
      <div className="story-pair">
        {workflows.map(({ id, name, items }) => <div key={id} className={`story-workflow workflow-${id}`}>
          <h3><VcsIcon vcs={id} />{name}</h3>
          <RevisionGraph vcs={id} />
          <ul>{items.map(([Icon, key]) => <li key={key}><Icon />{t(`story.art.${key}`)}</li>)}</ul>
          <a className="site-story-link site-art-controls" href="#features" onClick={() => onPreview(id)}>{t("story.try", { name })}<ArrowUpIcon /></a>
        </div>)}
      </div>
    </section>
    <div className="story-pair story-tools">
      <section aria-labelledby="story-design">
        <h2 id="story-design"><MonitorIcon />{t("story.design.title")}</h2>
        <p>{t("story.design.body")}</p>
        <figure className="site-story-visual"><DesignScene /></figure>
      </section>
      <section aria-labelledby="story-games">
        <h2 id="story-games"><ImageIcon />{t("story.games.title")}</h2>
        <p>{t("story.games.body")}</p>
        <figure className="site-story-visual"><GamesScene /></figure>
      </section>
    </div>
    <section className="story-runtime" aria-labelledby="story-rust">
      <div><h2 id="story-rust">{t("story.rust.title")}</h2><p>{t("story.rust.body")}</p></div>
      <figure className="site-story-visual"><RustScene /></figure>
    </section>
    <section id="source" className="story-source" aria-labelledby="story-source">
      <SourceMark />
      <h2 id="story-source">{t("story.source.title")}</h2>
      <p>{t("story.source.body")}</p>
      <a className="site-story-link" href={REPOSITORY_URL}>{t("story.source.link")}<ArrowUpRightIcon /></a>
    </section>
  </div>;
}
