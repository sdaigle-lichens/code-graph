import { Link } from "@tanstack/react-router";
import { BookOpenIcon, CopyIcon, GraphIcon } from "@phosphor-icons/react";
import CopyableText from "@repo/ui/copyable-text";
import type { ConceptListResult, ConceptSummary } from "../../../shared/ipc";
import Badge from "./badge";

const linkClass =
  "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold text-(--primary) no-underline transition-colors hover:bg-(--primary-dim)";

function ConceptTableRow({ concept, storeAvailable }: { concept: ConceptSummary; storeAvailable: boolean }) {
  const { name } = concept;
  const count = (n: number) => (storeAvailable ? n.toLocaleString("en") : "–");
  return (
    <tr className="border-t border-(--line) transition-colors hover:bg-(--bg-2)" data-concept={name}>
      <th scope="row" className="py-2.5 pr-3 pl-5 text-left font-semibold text-(--ink)">
        <span className="flex flex-wrap items-center gap-2">
          {name}
          {!concept.inConfig && <Badge tone="bad">Not in config</Badge>}
          {concept.inConfig && concept.badges.neverExtracted && (
            <CopyableText text={concept.extractCommand} previewText={`Click to copy: ${concept.extractCommand}`}>
              <Badge tone="warn">
                <span className="inline-flex items-center gap-1">
                  Not in the graph yet
                  <CopyIcon size={12} />
                </span>
              </Badge>
            </CopyableText>
          )}
        </span>
      </th>
      <td className="px-3 py-2.5 text-right tabular-nums">{count(concept.liveVertices)}</td>
      <td className="px-3 py-2.5 text-right tabular-nums">{count(concept.liveEdges)}</td>
      <td className="py-2.5 pr-3 pl-3 text-right whitespace-nowrap">
        {concept.liveVertices > 0 && (
          <Link to="/graph" search={{ concept: name }} className={linkClass}>
            <GraphIcon size={15} />
            Graph
          </Link>
        )}
        <Link to="/graph" search={{ concept: name, view: "overview" }} className={linkClass}>
          <BookOpenIcon size={15} />
          Overview
        </Link>
      </td>
    </tr>
  );
}

/** Every concept of the project, one row each, with its links to the graph and the overview page. */
export default function ConceptTable({ list }: { list: ConceptListResult }) {
  if (list.concepts.length === 0) {
    return (
      <p className="m-0 rounded-xl border border-dashed border-(--line-2) px-6 py-8 text-center text-[13px] text-(--ink-3)">
        No concepts yet.
      </p>
    );
  }
  return (
    <div className="overflow-x-auto rounded-xl border border-(--line) bg-(--bg-elev) shadow-(--shadow-1)">
      <table className="w-full border-collapse text-[13px] text-(--ink-2)">
        <thead className="text-xs text-(--ink-3)">
          <tr>
            <th className="py-2.5 pr-3 pl-5 text-left font-medium">Concept</th>
            <th className="px-3 py-2.5 text-right font-medium">Vertices</th>
            <th className="px-3 py-2.5 text-right font-medium">Edges</th>
            <th className="px-3 py-2.5">
              <span className="sr-only">Links</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {list.concepts.map((c) => (
            <ConceptTableRow key={c.name} concept={c} storeAvailable={list.storeAvailable} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
