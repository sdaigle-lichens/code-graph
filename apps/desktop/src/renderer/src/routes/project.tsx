import { useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, PlusIcon, XIcon } from "@phosphor-icons/react";
import Button from "@repo/ui/button";
import type { ConceptListResult, GraphStatus } from "../../../shared/ipc";
import { api, unwrap } from "../lib/api";
import { useAsync } from "../lib/use-async";
import ProjectDetails, { InitOffer, needsAttention } from "../components/project-details";
import ConceptTable from "../components/concept-table";
import AddConceptForm from "../components/add-concept-form";

export const Route = createFileRoute("/project")({ component: ProjectPage });

function ProjectPage() {
  const navigate = useNavigate();
  const project = useAsync(async () => unwrap(await api.project.get()), []);
  const root = project.data?.current?.root ?? null;
  const [adding, setAdding] = useState(false);

  const status = useAsync<GraphStatus | null>(async () => (root ? unwrap(await api.graph.status()) : null), [root]);
  const concepts = useAsync<ConceptListResult | null>(
    async () => (root ? unwrap(await api.concept.list()) : null),
    [root]
  );

  // Project switched elsewhere (or closed): follow the main process, don't show stale data.
  useEffect(() => api.project.onChanged(() => project.reload()), [project.reload]);

  useEffect(() => {
    if (!project.loading && !project.error && !root) void navigate({ to: "/" });
  }, [project.loading, project.error, root, navigate]);

  const list = concepts.data;
  const canManage = list?.configRoot != null;
  const details = status.data && (status.data.config || status.data.configError) && (
    <ProjectDetails key={status.data.root} status={status.data} />
  );
  const detailsFirst = status.data !== null && needsAttention(status.data);
  return (
    <main className="mx-auto max-w-3xl space-y-5 p-8">
      <header>
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs text-(--ink-3) no-underline hover:text-(--ink)"
        >
          <ArrowLeftIcon size={14} />
          Projects
        </Link>
        <div className="mt-3 flex items-end gap-4">
          <div className="min-w-0 flex-1">
            <h1 className="m-0 text-2xl font-bold tracking-tight text-(--ink)">{project.data?.current?.name}</h1>
            <div className="mt-1 truncate font-mono text-xs text-(--ink-3)">{root}</div>
          </div>
          {canManage && (
            <Button
              variant="secondary"
              onClick={() => setAdding(!adding)}
              icon={adding ? <XIcon size={14} /> : <PlusIcon size={14} />}
            >
              {adding ? "Cancel" : "Add concept"}
            </Button>
          )}
        </div>
      </header>

      {(project.error || status.error) && <p className="text-[13px] text-(--red)">{project.error ?? status.error}</p>}
      {concepts.error && <p className="text-[13px] text-(--red)">{concepts.error}</p>}
      {status.data && !status.data.config && !status.data.configError && (
        <InitOffer
          status={status.data}
          onDone={(s) => {
            status.set(s);
            concepts.reload();
          }}
        />
      )}
      {detailsFirst && details}

      {canManage && adding && (
        <AddConceptForm
          onAdded={(r) => {
            concepts.set(r);
            status.reload();
            setAdding(false);
          }}
        />
      )}
      {canManage && <ConceptTable list={list} />}
      {!detailsFirst && details}
    </main>
  );
}
