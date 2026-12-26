import { useState } from "react";
import Button from "@repo/ui/button";
import { Field, Input } from "@repo/ui/field";
import { toast } from "@repo/ui/toast";
import type { GraphStatus } from "../../../shared/ipc";
import { api, message, unwrap } from "../lib/api";
import Badge from "./badge";

function isInside(file: string, root: string): boolean {
  const r = root.replace(/[\\/]+$/, "");
  return file === r || file.startsWith(r + "/") || file.startsWith(r + "\\");
}

/** The config or the store is unusable, so the details belong in plain sight. */
export function needsAttention({ configError, store }: GraphStatus): boolean {
  return configError !== null || store.error !== null || (store.present && !store.schemaMatches);
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-3 py-1.5 text-[13px]">
      <div className="w-28 shrink-0 text-(--ink-3)">{label}</div>
      <div className="min-w-0 flex-1 break-all text-(--ink)">{children}</div>
    </div>
  );
}

export function InitOffer({ status, onDone }: { status: GraphStatus; onDone: (s: GraphStatus) => void }) {
  const [project, setProject] = useState(status.defaults.project);
  const [tsconfig, setTsconfig] = useState(status.defaults.tsconfig);
  const [busy, setBusy] = useState(false);

  async function accept() {
    setBusy(true);
    try {
      onDone(unwrap(await api.graph.init({ project: project.trim(), tsconfig: tsconfig.trim() })));
      toast("Created scribe.config.json");
    } catch (e) {
      toast(message(e), { variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-xl border border-(--line) bg-(--bg-elev) p-5 shadow-(--shadow-1)">
      <div className="text-[13px] font-semibold text-(--ink)">code-graph is not set up in this project</div>
      <p className="m-0 mt-1 text-xs text-(--ink-3)">
        Nothing has been written to this directory. Creating the config writes only scribe.config.json; the graph store
        is created when the pipeline first runs.
      </p>
      <Field label="Project name">
        <Input value={project} onChange={setProject} aria-label="Project name" />
      </Field>
      <Field label="tsconfig path" hint="Relative to the project directory.">
        <Input value={tsconfig} onChange={setTsconfig} mono aria-label="tsconfig path" />
      </Field>
      <Button variant="primary" onClick={accept} loading={busy} disabled={!project.trim() || !tsconfig.trim()}>
        Create scribe config
      </Button>
    </section>
  );
}

/** Where the config and the store are, and their state. Folded unless something is wrong. */
export default function ProjectDetails({ status }: { status: GraphStatus }) {
  const { config, configError, store } = status;
  return (
    <details open={needsAttention(status)} className="text-xs text-(--ink-3)">
      <summary className="cursor-pointer px-1 hover:text-(--ink)">Project details</summary>
      <div className="mt-2 rounded-xl border border-(--line) bg-(--bg-elev) px-5 py-3">
        <Row label="Scribe config">
          {configError ? (
            <span className="text-(--red)">Invalid config: {configError}</span>
          ) : (
            config && (
              <>
                <span className="font-mono text-xs">{config.path}</span>
                {!isInside(config.path, status.root) && (
                  <span className="mt-1 block text-xs text-(--ink-3)">Using config from a parent directory.</span>
                )}
              </>
            )
          )}
        </Row>
        <Row label="Graph store">
          {store.present ? (
            <span className="font-mono text-xs">{store.path}</span>
          ) : (
            <Badge tone="warn">Not present</Badge>
          )}
        </Row>
        {store.present && (
          <Row label="Schema version">
            <span className="flex items-center gap-2">
              {store.schemaVersion ?? "unknown"} (expected {store.expectedSchemaVersion})
              {!store.schemaMatches && <Badge tone="bad">Mismatch</Badge>}
            </span>
          </Row>
        )}
        {store.error && (
          <Row label="Store error">
            <span className="text-(--red)">{store.error}</span>
          </Row>
        )}
        {store.counts && (
          <Row label="Totals">
            {store.counts.vertices.toLocaleString("en")} vertices, {store.counts.edges.toLocaleString("en")} edges,{" "}
            {store.counts.docs.toLocaleString("en")} docs
          </Row>
        )}
      </div>
    </details>
  );
}
