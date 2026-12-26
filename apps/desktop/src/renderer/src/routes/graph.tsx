import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, BookOpenIcon, GraphIcon, ListIcon } from "@phosphor-icons/react";
import type { ConceptGraph, ConceptListResult } from "../../../shared/ipc";
import { api, message, unwrap } from "../lib/api";
import { useAsync } from "../lib/use-async";
import { defaultEnabledTypes, edgeCounts, layoutGraph, neighborsOf } from "../lib/graph-model";
import { DOCUMENTATION_EDGES } from "../lib/graph-palette";
import GraphCanvas from "../components/graph-canvas";
import EdgeToolbar from "../components/edge-toolbar";
import VertexPanel from "../components/vertex-panel";
import ConceptOverviewView from "../components/concept-overview";
import ConceptSidebar from "../components/concept-sidebar";
import DeleteConceptDialog from "../components/delete-concept-dialog";

type GraphSearch = { concept?: string; view?: "overview" };

export const Route = createFileRoute("/graph")({
  validateSearch: (s: Record<string, unknown>): GraphSearch => ({
    ...(typeof s.concept === "string" && s.concept ? { concept: s.concept } : {}),
    ...(s.view === "overview" ? { view: "overview" as const } : {}),
  }),
  component: GraphPage,
});

const MENU_KEY = "concept-menu";

const switchClass = (active: boolean) =>
  `flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold no-underline transition-colors ${active ? "bg-(--bg-elev) text-(--ink) shadow-(--shadow-1)" : "text-(--ink-3) hover:text-(--ink)"}`;

function GraphPage() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const concepts = useAsync<ConceptListResult>(async () => unwrap(await api.concept.list()), []);
  const project = useAsync(async () => unwrap(await api.project.get()), []);
  const showOverview = search.view === "overview";
  const all = concepts.data?.concepts ?? [];
  const withVertices = all.filter((c) => c.liveVertices > 0);
  // An overview needs no vertices, so a docs-only concept can be the default there, not in the graph view.
  const concept = search.concept ?? withVertices[0]?.name ?? (showOverview ? all[0]?.name : undefined) ?? null;

  const [menuOpen, setMenuOpen] = useState(() => window.localStorage.getItem(MENU_KEY) !== "closed");
  const toggleMenu = () => {
    window.localStorage.setItem(MENU_KEY, menuOpen ? "closed" : "open");
    setMenuOpen(!menuOpen);
  };

  const graph = useAsync<ConceptGraph | null>(
    async () => (concept ? unwrap(await api.concept.graph({ concept })) : null),
    [concept]
  );
  // A stale response for the previous concept is never drawn under the new selection.
  const data = graph.data && graph.data.concept === concept ? graph.data : null;

  const [toggled, setToggled] = useState<{ concept: string | null; enabled: Set<string> } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ key: string; n: number } | null>(null);

  useEffect(() => setToggled(null), [concept]);

  const enabled = useMemo(
    () =>
      toggled && toggled.concept === concept
        ? toggled.enabled
        : data
          ? defaultEnabledTypes(data.edges)
          : new Set<string>(),
    [toggled, concept, data]
  );
  const counts = useMemo(() => (data ? edgeCounts(data.edges) : []), [data]);
  const laidOut = useMemo(() => {
    if (!data) return { layout: null, error: null };
    try {
      return { layout: layoutGraph(data, enabled), error: null };
    } catch (e) {
      return { layout: null, error: `Layout failed: ${message(e)}` };
    }
  }, [data, enabled]);
  const layout = laidOut.layout;

  // Keys are content hashes, stable across re-extraction, so a selection survives a refetch.
  const vertex = data && selected ? (data.vertices.find((v) => v._key === selected) ?? null) : null;
  const neighbors = useMemo(() => (data && vertex ? neighborsOf(data, vertex._key) : []), [data, vertex]);

  function toggle(type: string) {
    const next = new Set(enabled);
    if (next.has(type)) next.delete(type);
    else next.add(type);
    setToggled({ concept, enabled: next });
    // Turning documentation edges on: bring the skill-document hub into view.
    if (next.has(type) && DOCUMENTATION_EDGES.includes(type as never) && data?.doc)
      setFocus({ key: data.doc._key, n: (focus?.n ?? 0) + 1 });
  }

  return (
    <main className="flex h-screen flex-col">
      <header className="flex items-center gap-3 border-b border-(--line) bg-(--bg-elev) px-3 py-2">
        <button
          type="button"
          onClick={toggleMenu}
          aria-expanded={menuOpen}
          aria-controls={MENU_KEY}
          aria-label="Concepts menu"
          title={menuOpen ? "Hide the concepts" : "Show the concepts"}
          className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-(--ink-2) transition-colors hover:bg-(--bg-2) hover:text-(--ink)"
        >
          <ListIcon size={18} />
        </button>
        <Link
          to="/project"
          title="Back to the project"
          className="flex shrink-0 items-center gap-1.5 text-xs text-(--ink-3) no-underline hover:text-(--ink)"
        >
          <ArrowLeftIcon size={14} />
          {project.data?.current?.name ?? "Project"}
        </Link>
        <h1 className="m-0 min-w-0 flex-1 truncate text-base font-bold tracking-tight text-(--ink)">{concept}</h1>
        {concept && (
          <nav aria-label="View" className="flex shrink-0 items-center gap-0.5 rounded-lg bg-(--bg-2) p-1 text-xs">
            <Link
              to="/graph"
              search={{ concept }}
              aria-current={showOverview ? undefined : "page"}
              className={switchClass(!showOverview)}
            >
              <GraphIcon size={15} />
              Graph
            </Link>
            <Link
              to="/graph"
              search={{ concept, view: "overview" }}
              aria-current={showOverview ? "page" : undefined}
              className={switchClass(showOverview)}
            >
              <BookOpenIcon size={15} />
              Overview
            </Link>
          </nav>
        )}
      </header>
      <div className="flex min-h-0 flex-1">
        {menuOpen && (
          <ConceptSidebar
            id={MENU_KEY}
            concepts={all}
            concept={concept}
            showOverview={showOverview}
            onSwitch={() => setSelected(null)}
            onDelete={setDeleting}
          />
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {showOverview ? (
            <div className="min-h-0 flex-1 overflow-y-auto">
              {concepts.error && <p className="m-0 px-4 py-2 text-[13px] text-(--red)">{concepts.error}</p>}
              {concept && <ConceptOverviewView concept={concept} />}
              {!concepts.loading && !concepts.error && !concept && (
                <p className="m-0 px-4 py-6 text-[13px] text-(--ink-3)">This project has no concept yet.</p>
              )}
            </div>
          ) : (
            <>
              {data && (
                <div className="flex items-center gap-4 border-b border-(--line) px-5 py-2">
                  <div className="min-w-0 flex-1">
                    <EdgeToolbar counts={counts} enabled={enabled} onToggle={toggle} />
                  </div>
                  <span className="shrink-0 text-right text-xs text-(--ink-3)" data-testid="graph-summary">
                    {data.vertices.length} vertices · {data.edges.length} edges
                    {layout && (layout.skipped > 0 || layout.selfLoops > 0) && (
                      <span className="block text-[11px]">
                        {[
                          layout.skipped > 0 && `${layout.skipped} to other concepts`,
                          layout.selfLoops > 0 && `${layout.selfLoops} self-references`,
                        ]
                          .filter(Boolean)
                          .join(" and ")}{" "}
                        not drawn
                      </span>
                    )}
                  </span>
                </div>
              )}

              {(concepts.error || graph.error || laidOut.error) && (
                <p className="m-0 px-4 py-2 text-[13px] text-(--red)">
                  {concepts.error ?? graph.error ?? laidOut.error}
                </p>
              )}
              {!concepts.loading && !concepts.error && withVertices.length === 0 && (
                <p className="m-0 px-4 py-6 text-[13px] text-(--ink-3)">
                  No concept has live vertices yet. Run the extract and apply pipeline first.
                </p>
              )}

              <div className="flex min-h-0 flex-1">
                <div className="min-w-0 flex-1">
                  {layout && (
                    <GraphCanvas
                      key={concept}
                      layout={layout}
                      selected={selected}
                      focus={focus}
                      onSelect={setSelected}
                    />
                  )}
                  {graph.loading && !layout && <p className="m-0 px-4 py-6 text-[13px] text-(--ink-3)">Loading…</p>}
                </div>
                {vertex && (
                  <VertexPanel
                    vertex={vertex}
                    neighbors={neighbors}
                    onSelect={setSelected}
                    onClose={() => setSelected(null)}
                  />
                )}
              </div>
            </>
          )}
        </div>
      </div>
      <DeleteConceptDialog
        name={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={() => void navigate({ to: "/project" })}
      />
    </main>
  );
}
