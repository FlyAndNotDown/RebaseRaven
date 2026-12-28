import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ConflictSegment } from "@/lib/conflict-text";

const GROUP_SIZE = 12;
type RenderSegment = (segment: ConflictSegment, position: number) => ReactNode;

/** Bound the number of native editors and syntax requests in a large merge.
 * Keep the active group mounted so previous/next can scroll to it immediately.
 */
export function ConflictBlocks({ segments, active, split, render }: {
  segments: ConflictSegment[];
  active: number;
  split: boolean;
  render: RenderSegment;
}) {
  const groups = useMemo(() => {
    if (segments.length < 80 || typeof IntersectionObserver === "undefined") return null;
    const result = [];
    for (let i = 0; i < segments.length; i += GROUP_SIZE) {
      result.push(segments.slice(i, i + GROUP_SIZE));
    }
    return result;
  }, [segments]);

  return <div className="min-h-0 flex-1 overflow-auto">
    <div className="min-w-0 py-2">
      {groups ? groups.map((group, index) => (
        <BlockGroup key={index} group={group} split={split} start={index * GROUP_SIZE}
          active={group.some(segment => segment.kind === "conflict" && segment.index === active)}
          render={render} />
      )) : segments.map(render)}
    </div>
  </div>;
}

function BlockGroup({ group, start, active, split, render }: {
  group: ConflictSegment[];
  start: number;
  active: boolean;
  split: boolean;
  render: RenderSegment;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(start === 0);
  const [measured, setMeasured] = useState<{ height: number; split: boolean } | null>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      if (entry.isIntersecting) {
        setVisible(true);
      } else if (entry.boundingClientRect.height > 0 && node.childElementCount &&
          !node.matches(":focus-within") && !node.querySelector("details[open]")) {
        setMeasured({ height: entry.boundingClientRect.height, split });
        setVisible(false);
      }
    }, { root: node.parentElement?.parentElement, rootMargin: "800px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [split]);

  const mounted = visible || active;
  const height = mounted ? undefined : measured && measured.split === split ? measured.height : estimateHeight(group, split);
  return <div className="flow-root" ref={ref} style={{ height }}>
    {mounted && group.map((segment, offset) => render(segment, start + offset))}
  </div>;
}

// Unwrapped fields use one 20px row per line. Actual group heights replace
// estimates after the first visit, accounting for toolbar wrapping and fonts.
function estimateHeight(group: ConflictSegment[], split: boolean) {
  function fieldHeight(text: string) {
    let rows = 1;
    for (let i = 0; i < text.length - 1; i++) if (text[i] === "\n") rows++;
    return rows * 20;
  }
  let height = 0;
  for (const segment of group) {
    if (segment.kind === "text") height += fieldHeight(segment.text);
    else {
      const ours = 20 + fieldHeight(segment.hunk.ours);
      const theirs = 20 + fieldHeight(segment.hunk.theirs);
      height += 40 + (split ? Math.max(ours, theirs) : ours + theirs) + (segment.hunk.hasBase ? 24 : 0);
    }
  }
  return height;
}
