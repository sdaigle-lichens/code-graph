import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CornersOutIcon, MinusIcon, PlusIcon } from "@phosphor-icons/react";
import type { GraphLayout, LayoutEdge } from "../lib/graph-model";
import { EDGE_TYPES, SKILL_DOC_TYPE, VERTEX_TYPES, edgeStyle, nodeStyle } from "../lib/graph-palette";

const ZOOMS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
const MIN_FIT = 0.15;

/** The routed points as a smooth line: each corner becomes a curve between the midpoints around it. */
function pathOf({ points }: LayoutEdge): string {
  const [first, ...rest] = points;
  const last = rest.pop();
  if (!first || !last) return "";
  let d = `M${first.x},${first.y}`;
  rest.forEach((p, i) => {
    const next = rest[i + 1] ?? last;
    d += `Q${p.x},${p.y} ${(p.x + next.x) / 2},${(p.y + next.y) / 2}`;
  });
  return `${d}L${last.x},${last.y}`;
}

const zoomButton =
  "flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent px-1.5 text-(--ink-2) hover:bg-(--bg-2) hover:text-(--ink)";
const floating = "absolute rounded-lg border border-(--line) bg-(--bg-elev) text-xs shadow-(--shadow-2)";

function Legend({ layout }: { layout: GraphLayout }) {
  const present = new Set(layout.nodes.map((n) => n.type));
  const known: string[] = [SKILL_DOC_TYPE, ...VERTEX_TYPES];
  const types = [...known.filter((t) => present.has(t)), ...[...present].filter((t) => !known.includes(t))];
  return (
    <ul
      aria-label="Node colors"
      className={`${floating} pointer-events-none bottom-4 left-4 m-0 flex max-w-[60%] list-none flex-wrap gap-x-3 gap-y-1 px-3 py-2 text-(--ink-2)`}
    >
      {types.map((t) => (
        <li key={t} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2.5 rounded-full" style={{ background: nodeStyle(t).stroke }} />
          {t}
        </li>
      ))}
    </ul>
  );
}

interface Props {
  layout: GraphLayout;
  selected: string | null;
  /** Scroll this node into view whenever `n` changes. */
  focus?: { key: string; n: number } | null;
  /** Null when the empty canvas is clicked. */
  onSelect: (key: string | null) => void;
}

/** SVG canvas. The scroll container is the pan. Positions come from the layout. */
export default function GraphCanvas({ layout, selected, focus, onSelect }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [scale, setScale] = useState(1);
  /** The point of the drawing to keep in the middle of the view across a zoom. */
  const center = useRef<{ x: number; y: number } | null>(null);

  const markerTypes = useMemo(() => {
    const seen = new Set<string>(EDGE_TYPES);
    for (const e of layout.edges) seen.add(e.type);
    return [...seen];
  }, [layout]);

  // With a node selected, everything it is not directly linked to fades. A selection with no node in
  // this layout fades nothing.
  const linked = useMemo(() => {
    if (!selected || !layout.nodes.some((n) => n.key === selected)) return null;
    const keys = new Set([selected]);
    for (const e of layout.edges) {
      if (e.from === selected) keys.add(e.to);
      if (e.to === selected) keys.add(e.from);
    }
    return keys;
  }, [layout, selected]);

  /** Where the drawing starts inside the scrolled content: a small one is centred. */
  function origin(el: HTMLDivElement, drawing: SVGSVGElement) {
    const a = el.getBoundingClientRect();
    const b = drawing.getBoundingClientRect();
    return { x: b.left - a.left + el.scrollLeft, y: b.top - a.top + el.scrollTop };
  }

  function zoomTo(next: number | undefined) {
    const el = box.current;
    if (!next || !el || !svg.current) return;
    const o = origin(el, svg.current);
    center.current = {
      x: (el.scrollLeft + el.clientWidth / 2 - o.x) / scale,
      y: (el.scrollTop + el.clientHeight / 2 - o.y) / scale,
    };
    setScale(next);
  }

  function fit() {
    const el = box.current;
    if (!el || !layout.width || !layout.height) return;
    zoomTo(Math.max(MIN_FIT, Math.min(1, el.clientWidth / layout.width, el.clientHeight / layout.height)));
  }

  useLayoutEffect(() => {
    const el = box.current;
    const c = center.current;
    center.current = null;
    if (!el || !c || !svg.current) return;
    const o = origin(el, svg.current);
    el.scrollTo({
      left: o.x + c.x * scale - el.clientWidth / 2,
      top: o.y + c.y * scale - el.clientHeight / 2,
    });
  }, [scale]);

  function reveal(key: string | null | undefined, always: boolean) {
    const el = box.current;
    const n = key ? layout.nodes.find((x) => x.key === key) : undefined;
    if (!el || !n || !svg.current) return;
    const o = origin(el, svg.current);
    const x = o.x + n.x * scale;
    const y = o.y + n.y * scale;
    const inX = x - n.width * scale > el.scrollLeft && x + n.width * scale < el.scrollLeft + el.clientWidth;
    const inY = y - n.height * scale > el.scrollTop && y + n.height * scale < el.scrollTop + el.clientHeight;
    if (always || !inX || !inY) el.scrollTo({ left: x - el.clientWidth / 2, top: y - el.clientHeight / 2 });
  }

  // Only when the selection or focus request changes; a toggle re-layout must not yank the viewport.
  /* eslint-disable react-hooks/exhaustive-deps */
  useEffect(() => reveal(selected, false), [selected]);
  useEffect(() => reveal(focus?.key, true), [focus?.n]);
  /* eslint-enable react-hooks/exhaustive-deps */

  return (
    <div className="relative h-full w-full">
      <div
        ref={box}
        data-testid="graph-canvas"
        className="graph-canvas h-full w-full overflow-auto"
        onClick={() => onSelect(null)}
      >
        <div className="flex min-h-full w-max min-w-full items-center justify-center">
          <svg
            ref={svg}
            width={layout.width * scale}
            height={layout.height * scale}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            className="block shrink-0"
            role="img"
            aria-label={`Concept graph, ${layout.nodes.length} nodes and ${layout.edges.length} edges`}
            data-nodes={layout.nodes.length}
            data-edges={layout.edges.length}
          >
            <defs>
              {markerTypes.map((t) => (
                <marker
                  key={t}
                  id={`arrow-${t}`}
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M0,1 L10,5 L0,9 z" style={{ fill: edgeStyle(t).stroke }} />
                </marker>
              ))}
            </defs>
            <g fill="none">
              {layout.edges.map((e) => {
                const s = edgeStyle(e.type);
                const touches = e.from === selected || e.to === selected;
                return (
                  <path
                    key={e.key}
                    d={pathOf(e)}
                    data-edge-type={e.type}
                    className="transition-opacity duration-150"
                    style={{
                      stroke: s.stroke,
                      strokeWidth: linked && touches ? s.width + 0.8 : s.width,
                      strokeDasharray: s.dash,
                      opacity: !linked ? 0.6 : touches ? 1 : 0.1,
                    }}
                    markerEnd={`url(#arrow-${e.type})`}
                  />
                );
              })}
            </g>
            <g>
              {layout.nodes.map((n) => {
                const s = nodeStyle(n.type);
                const isSel = n.key === selected;
                const rx = n.isDoc ? n.height / 2 : 10;
                return (
                  <g
                    key={n.key}
                    data-node={n.key}
                    data-type={n.type}
                    transform={`translate(${n.x - n.width / 2},${n.y - n.height / 2})`}
                    className={`graph-node transition-opacity duration-150 ${n.isDoc ? "cursor-default" : "cursor-pointer"}`}
                    style={{ opacity: linked && !linked.has(n.key) ? 0.25 : 1 }}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      if (!n.isDoc) onSelect(n.key);
                    }}
                  >
                    <title>{`${n.name}\n${n.detail}`}</title>
                    {/* Opaque base, so an edge passing behind a node never shows through it. */}
                    <rect width={n.width} height={n.height} rx={rx} style={{ fill: "var(--bg-elev)" }} />
                    <rect
                      width={n.width}
                      height={n.height}
                      rx={rx}
                      className="graph-node-box"
                      style={{
                        fill: s.fill,
                        stroke: s.stroke,
                        strokeWidth: isSel ? 2.5 : 1.25,
                        strokeOpacity: isSel || n.isDoc ? 1 : 0.45,
                      }}
                    />
                    <text x={10} y={18} style={{ fill: "var(--ink)", fontSize: 12, fontWeight: 600 }}>
                      {n.name}
                    </text>
                    <text x={10} y={34} style={{ fill: "var(--ink-3)", fontSize: 10, fontFamily: "var(--font-mono)" }}>
                      {n.detail}
                    </text>
                    {n.stale && <circle cx={n.width - 9} cy={9} r={3.5} style={{ fill: "var(--yellow)" }} />}
                  </g>
                );
              })}
            </g>
          </svg>
        </div>
      </div>
      <Legend layout={layout} />
      <div role="group" aria-label="Zoom" className={`${floating} right-4 bottom-4 flex items-center gap-0.5 p-1`}>
        <button
          type="button"
          aria-label="Zoom out"
          className={zoomButton}
          onClick={() => zoomTo(ZOOMS.findLast((z) => z < scale - 0.001))}
        >
          <MinusIcon size={14} />
        </button>
        <span className="w-10 text-center text-(--ink-2) tabular-nums">{Math.round(scale * 100)}%</span>
        <button
          type="button"
          aria-label="Zoom in"
          className={zoomButton}
          onClick={() => zoomTo(ZOOMS.find((z) => z > scale + 0.001))}
        >
          <PlusIcon size={14} />
        </button>
        <button
          type="button"
          aria-label="Show the whole graph"
          title="Show the whole graph"
          className={zoomButton}
          onClick={fit}
        >
          <CornersOutIcon size={15} />
        </button>
      </div>
    </div>
  );
}
