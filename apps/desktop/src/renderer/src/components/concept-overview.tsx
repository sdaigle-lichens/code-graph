import { isValidElement } from "react";
import type { ReactNode } from "react";
import Markdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowsClockwiseIcon, CopyIcon } from "@phosphor-icons/react";
import CopyableText from "@repo/ui/copyable-text";
import type { ConceptOverview, OverviewFreshness } from "../../../shared/ipc";
import { api, unwrap } from "../lib/api";
import { useAsync } from "../lib/use-async";
import Badge from "./badge";
import MermaidDiagram from "./mermaid-diagram";

/** The source of a ```mermaid block, or null for any other `<pre>` content. */
function mermaidSource(children: ReactNode): string | null {
  if (!isValidElement<{ className?: string; children?: ReactNode }>(children)) return null;
  const { className, children: text } = children.props;
  return className?.split(" ").includes("language-mermaid") ? String(text) : null;
}

const components: Components = {
  pre({ children }) {
    const source = mermaidSource(children);
    return source === null ? <pre>{children}</pre> : <MermaidDiagram source={source} />;
  },
  // A web link opens in the browser (setWindowOpenHandler). Any other target would navigate the app
  // window away from the app, so it stays text.
  a({ href, children }) {
    return href && /^https?:\/\//i.test(href) ? (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    );
  },
  // The CSP blocks remote images, and a relative path has nothing to resolve against here.
  img: ({ alt }) => <em>{alt ? `[image: ${alt}]` : "[image]"}</em>,
};

function Command({ text }: { text: string }) {
  return (
    <CopyableText
      text={text}
      className="inline-flex items-center gap-2 rounded-md bg-(--bg-2) px-2 py-1 font-mono text-xs text-(--ink)"
    >
      {text}
      <CopyIcon size={13} className="shrink-0 text-(--ink-3)" />
    </CopyableText>
  );
}

function FreshnessBadge({ freshness }: { freshness: OverviewFreshness }) {
  if (freshness.state === "current") return <Badge tone="ok">Up to date</Badge>;
  if (freshness.state === "outdated") return <Badge tone="warn">Outdated</Badge>;
  return <Badge tone="info">Not checked</Badge>;
}

function FreshnessNote({ freshness, command }: { freshness: OverviewFreshness; command: string }) {
  if (freshness.state === "current") return null;
  return (
    <div className="mb-6 rounded-xl border border-(--line) bg-(--bg-elev) p-4 text-[13px] text-(--ink-2)">
      {freshness.state === "outdated" ? (
        <>
          <details>
            <summary className="cursor-pointer">
              {freshness.files.length === 1 ? "1 listed file" : `${freshness.files.length} listed files`} changed since
              this page was written, so parts of it may be wrong.
            </summary>
            <ul className="mt-2 mb-0 pl-5">
              {freshness.files.map((f) => (
                <li key={f}>
                  <code className="text-xs break-all">{f}</code>
                </li>
              ))}
            </ul>
          </details>
          <div className="mt-3">
            To update it, run this in Claude Code: <Command text={command} />
          </div>
        </>
      ) : (
        <>Cannot tell whether this page is up to date. {freshness.reason}</>
      )}
    </div>
  );
}

/** The human explanation of a concept: docs/concepts/<concept>.md, or how to create it. */
export default function ConceptOverviewView({ concept }: { concept: string }) {
  const overview = useAsync<ConceptOverview>(async () => unwrap(await api.concept.overview({ concept })), [concept]);
  if (overview.error) return <p className="m-0 px-4 py-6 text-[13px] text-(--red)">{overview.error}</p>;
  // A stale response for the previous concept is never shown under the new selection.
  const data = overview.data?.concept === concept ? overview.data : null;
  if (!data) return <p className="m-0 px-4 py-6 text-[13px] text-(--ink-3)">Loading…</p>;

  const refresh = (
    <button
      type="button"
      onClick={overview.reload}
      disabled={overview.loading}
      aria-label="Refresh"
      title="Refresh"
      className="flex size-8 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-(--ink-3) transition-colors hover:bg-(--bg-2) hover:text-(--ink)"
    >
      <ArrowsClockwiseIcon size={16} className={overview.loading ? "animate-spin" : ""} />
    </button>
  );
  if (!data.page) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-10 text-[13px] text-(--ink-2)" data-testid="overview-missing">
        <p className="mt-0">
          <strong className="text-(--ink)">{concept}</strong> has no overview page yet. To write one, run this in Claude
          Code, in the project:
        </p>
        <Command text={data.writeCommand} />
        <p>
          It creates <code>{data.path}</code>, a page for people: a small diagram, a worked example and plain
          explanations.
        </p>
        {refresh}
      </div>
    );
  }
  const { page } = data;
  return (
    <article className="mx-auto max-w-4xl px-6 pt-5 pb-16" data-testid="overview">
      <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-(--ink-3)">
        <FreshnessBadge freshness={page.freshness} />
        {page.updated && <span>Updated {page.updated}</span>}
        <code>{data.path}</code>
        <div className="flex-1" />
        {refresh}
      </div>
      <FreshnessNote freshness={page.freshness} command={data.writeCommand} />
      <div className="overview-prose rounded-2xl border border-(--line) bg-(--bg-elev) px-10 py-9 shadow-(--shadow-1)">
        <Markdown remarkPlugins={[remarkGfm]} components={components}>
          {page.body}
        </Markdown>
      </div>
    </article>
  );
}
