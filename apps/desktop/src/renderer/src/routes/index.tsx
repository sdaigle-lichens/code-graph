import { useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { FolderOpenIcon, XIcon } from "@phosphor-icons/react";
import Button from "@repo/ui/button";
import { toast } from "@repo/ui/toast";
import { api, message, unwrap } from "../lib/api";
import { timeAgo } from "../lib/time-ago";
import { useAsync } from "../lib/use-async";
import AppIcon from "../components/app-icon";

export const Route = createFileRoute("/")({ component: ProjectPicker });

function ProjectPicker() {
  const navigate = useNavigate();
  const state = useAsync(async () => unwrap(await api.project.get()), []);
  const [busy, setBusy] = useState(false);

  async function pick() {
    setBusy(true);
    try {
      const out = unwrap(await api.project.pick());
      if (!out.cancelled) await navigate({ to: "/project" });
    } catch (e) {
      toast(message(e), { variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function open(root: string) {
    try {
      unwrap(await api.project.open(root));
      await navigate({ to: "/project" });
    } catch (e) {
      toast(message(e), { variant: "error" });
      state.reload();
    }
  }

  async function forget(root: string) {
    try {
      state.set(unwrap(await api.project.forget(root)));
    } catch (e) {
      toast(message(e), { variant: "error" });
    }
  }

  const recent = state.data?.recent ?? [];
  return (
    <main className="mx-auto max-w-xl px-8 pt-20 pb-12">
      <header className="flex flex-col items-center text-center">
        <AppIcon />
        <h1 className="mt-5 mb-0 text-2xl font-bold tracking-tight text-(--ink)">code-graph</h1>
        <p className="mt-2 mb-6 text-sm text-(--ink-3)">See how a codebase fits together, one concept at a time.</p>
        <Button variant="primary" onClick={pick} loading={busy} icon={<FolderOpenIcon size={16} />}>
          Open project…
        </Button>
      </header>

      {state.error && <p className="mt-10 text-center text-[13px] text-(--red)">{state.error}</p>}
      {!state.loading && !state.error && recent.length === 0 && (
        <p className="mt-12 rounded-xl border border-dashed border-(--line-2) px-6 py-8 text-center text-[13px] text-(--ink-3)">
          No projects yet. Open a project folder to get started.
        </p>
      )}
      {recent.length > 0 && (
        <section aria-label="Recent projects" className="mt-12">
          <h2 className="mt-0 mb-2 px-1 text-xs font-semibold text-(--ink-3)">Recent projects</h2>
          <ul className="m-0 list-none divide-y divide-(--line) overflow-hidden rounded-xl border border-(--line) bg-(--bg-elev) p-0 shadow-(--shadow-2)">
            {recent.map((p) => (
              <li key={p.root} className="group flex items-center transition-colors hover:bg-(--bg-2)">
                <button
                  type="button"
                  onClick={() => open(p.root)}
                  title={p.root}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 border-0 bg-transparent py-3 pl-4 text-left"
                >
                  <span
                    aria-hidden="true"
                    className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-(--primary-dim) text-sm font-bold text-(--primary) uppercase"
                  >
                    {p.name.charAt(0)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-(--ink)">{p.name}</span>
                    <span className="block truncate font-mono text-[11px] text-(--ink-3)">{p.root}</span>
                  </span>
                  <span className="shrink-0 text-xs text-(--ink-3)">{timeAgo(p.lastOpened)}</span>
                </button>
                <button
                  type="button"
                  onClick={() => forget(p.root)}
                  aria-label={`Remove ${p.name} from recent projects`}
                  title="Remove from this list"
                  className="mx-2 flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-base text-(--ink-3) opacity-0 transition-opacity group-hover:opacity-100 hover:bg-(--bg-3) hover:text-(--ink) focus-visible:opacity-100"
                >
                  <XIcon size={14} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
