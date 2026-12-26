import type { ReactNode } from "react";
import { XIcon } from "@phosphor-icons/react";
import type { GraphVertex } from "../../../shared/ipc";
import type { Neighbor } from "../lib/graph-model";
import { edgeStyle, nodeStyle } from "../lib/graph-palette";
import Badge from "./badge";

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="mt-0 mb-1.5 flex items-center gap-2 text-xs font-semibold text-(--ink-3)">{children}</h3>;
}

function List({ label, items }: { label: string; items: string[] | undefined }) {
  if (!items || items.length === 0) return null;
  return (
    <section>
      <Heading>{label}</Heading>
      <ul className="m-0 list-none space-y-1 p-0 font-mono text-xs break-words text-(--ink-2)">
        {items.map((i, n) => (
          <li key={`${i}-${n}`}>{i}</li>
        ))}
      </ul>
    </section>
  );
}

interface Props {
  vertex: GraphVertex;
  neighbors: Neighbor[];
  onSelect: (key: string) => void;
  onClose: () => void;
}

export default function VertexPanel({ vertex, neighbors, onSelect, onClose }: Props) {
  const stale = vertex.agent?.stale === true;
  const groups = new Map<string, Neighbor[]>();
  for (const n of neighbors) {
    const k = `${n.direction}:${n.edgeType}`;
    groups.set(k, [...(groups.get(k) ?? []), n]);
  }
  return (
    <aside
      aria-label="Vertex details"
      data-testid="vertex-panel"
      className="h-full w-96 shrink-0 space-y-5 overflow-y-auto border-l border-(--line) bg-(--bg-elev) p-5"
    >
      <header>
        <div className="flex items-start gap-2">
          <h2 className="m-0 min-w-0 flex-1 text-lg leading-tight font-bold break-words text-(--ink)">{vertex.name}</h2>
          <button
            type="button"
            aria-label="Close panel"
            onClick={onClose}
            className="-mt-1 -mr-1 flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-lg text-(--ink-3) hover:bg-(--bg-2) hover:text-(--ink)"
          >
            <XIcon size={16} />
          </button>
        </div>
        <span
          className="mt-2 inline-block rounded-md px-2 py-0.5 text-[11px] font-semibold text-(--ink)"
          style={{ background: nodeStyle(vertex.type).fill }}
        >
          {vertex.type}
        </span>
        <div data-testid="vertex-location" className="mt-2 font-mono text-[11px] break-all text-(--ink-3)">
          {vertex.filepath}:{vertex.start_line}-{vertex.end_line}
        </div>
      </header>

      <section>
        <Heading>
          Purpose
          {stale && <Badge tone="warn">Stale</Badge>}
        </Heading>
        {vertex.purpose ? (
          <p className="m-0 text-[13px] leading-relaxed text-(--ink)">{vertex.purpose}</p>
        ) : (
          <p className="m-0 text-xs text-(--ink-3)">No agent-written purpose yet.</p>
        )}
        {stale && (
          <p data-testid="stale-note" className="m-0 mt-1 text-xs text-(--yellow)">
            The body changed after this purpose was written.
          </p>
        )}
      </section>

      <section>
        <Heading>Signature</Heading>
        <pre className="m-0 overflow-x-auto rounded-lg bg-(--bg-2) p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-(--ink)">
          {vertex.signature}
        </pre>
      </section>

      <List label="Inputs" items={vertex.inputs} />
      <List label="Outputs" items={vertex.outputs} />
      {vertex.tags && vertex.tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {vertex.tags.map((t) => (
            <span key={t} className="rounded-md bg-(--bg-2) px-2 py-0.5 text-[11px] text-(--ink-2)">
              {t}
            </span>
          ))}
        </div>
      )}

      <section>
        <Heading>Neighbors ({neighbors.length})</Heading>
        {neighbors.length === 0 && <p className="m-0 text-xs text-(--ink-3)">No edges.</p>}
        {[...groups.entries()].map(([k, list]) => (
          <div key={k} className="mb-3" data-neighbor-group={k}>
            <div className="mb-0.5 flex items-center gap-1.5 text-[11px] text-(--ink-3)">
              <span
                aria-hidden="true"
                className="inline-block h-0.5 w-4"
                style={{ background: edgeStyle(list[0]!.edgeType).stroke }}
              />
              {list[0]!.direction === "out" ? `${list[0]!.edgeType} →` : `← ${list[0]!.edgeType}`}
            </div>
            <ul className="-mx-2 my-0 list-none p-0 text-xs">
              {list.map((n) => (
                <li key={n.edgeKey}>
                  {n.vertex ? (
                    <button
                      type="button"
                      data-neighbor={n.key}
                      onClick={() => onSelect(n.key)}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-2 py-1 text-left font-mono text-(--ink) hover:bg-(--bg-2)"
                    >
                      <span
                        aria-hidden="true"
                        className="size-2 shrink-0 rounded-full"
                        style={{ background: nodeStyle(n.vertex.type).stroke }}
                      />
                      <span className="min-w-0 break-all">{n.vertex.name}</span>
                    </button>
                  ) : (
                    <span className="block px-2 py-1 font-mono text-(--ink-3)">
                      {n.isDoc ? "skill document" : `${n.key.slice(0, 12)} (outside this concept)`}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    </aside>
  );
}
