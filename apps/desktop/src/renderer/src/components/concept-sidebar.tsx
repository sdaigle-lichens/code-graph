import { Link } from "@tanstack/react-router";
import { TrashIcon } from "@phosphor-icons/react";

type SidebarConcept = { name: string; liveVertices: number };

/** The project's concepts, opened and closed by the navbar's menu button. */
export default function ConceptSidebar({
  id,
  concepts,
  concept,
  showOverview,
  onSwitch,
  onDelete,
}: {
  id: string;
  concepts: SidebarConcept[];
  concept: string | null;
  showOverview: boolean;
  onSwitch: () => void;
  onDelete: (concept: string) => void;
}) {
  return (
    <aside id={id} className="flex w-60 shrink-0 flex-col gap-3 border-r border-(--line) bg-(--bg-elev) p-3">
      <nav aria-label="Concepts" className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
        <h2 className="m-0 px-2 pb-1 text-[11px] font-semibold text-(--ink-3)">Concepts</h2>
        {concepts.map((c) => {
          const active = c.name === concept;
          // A concept without vertices has nothing to draw, so it always opens on its overview.
          const overview = showOverview || c.liveVertices === 0;
          return (
            <Link
              key={c.name}
              to="/graph"
              search={{ concept: c.name, ...(overview ? { view: "overview" as const } : {}) }}
              onClick={active ? undefined : onSwitch}
              aria-current={active ? "true" : undefined}
              title={c.name}
              className={`shrink-0 truncate rounded-md px-2 py-1.5 text-[13px] no-underline transition-colors ${active ? "bg-(--bg-2) font-semibold text-(--ink)" : "text-(--ink-2) hover:bg-(--bg-2) hover:text-(--ink)"}`}
            >
              {c.name}
            </Link>
          );
        })}
      </nav>
      {concept !== null && concepts.some((c) => c.name === concept) && (
        <button
          type="button"
          onClick={() => onDelete(concept)}
          title={`Delete ${concept}…`}
          className="flex h-8 shrink-0 cursor-pointer items-center gap-1.5 self-start rounded-md border-0 bg-transparent px-2 text-xs font-semibold text-(--red) transition-colors hover:bg-(--red-dim)"
        >
          <TrashIcon size={16} />
          Delete concept…
        </button>
      )}
    </aside>
  );
}
