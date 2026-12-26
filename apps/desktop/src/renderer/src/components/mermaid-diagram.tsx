import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { message } from "../lib/api";

const isDark = () => document.documentElement.classList.contains("dark");

/** The theme lives as a class on <html> (public/theme-bootstrap.js), so watch that. */
function onThemeChange(cb: () => void): () => void {
  const observer = new MutationObserver(cb);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

type Drawn = { source: string; svg: string } | { source: string; error: string };

/** Draws Mermaid text. The library is loaded on first use; a diagram that fails shows why, with its source. */
export default function MermaidDiagram({ source }: { source: string }) {
  const dark = useSyncExternalStore(onThemeChange, isDark);
  const id = `mermaid-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const [drawn, setDrawn] = useState<Drawn | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      let next: Drawn;
      try {
        const { default: mermaid } = await import("mermaid");
        // `stricter`: no click callbacks and no external links. The page is project content.
        const config = { theme: dark ? "dark" : "default", securityLevel: "stricter" } as const;
        next = { source, svg: (await mermaid.render(id, source, { config })).svg };
      } catch (e) {
        next = { source, error: message(e) };
      }
      if (live) setDrawn(next);
    })();
    return () => {
      live = false;
    };
  }, [source, dark, id]);

  if (!drawn || drawn.source !== source) return <p className="text-(--ink-3)">Drawing the diagram…</p>;
  if ("error" in drawn) {
    return (
      <div>
        <p className="text-(--red)">The diagram could not be drawn: {drawn.error}</p>
        <pre>
          <code>{source}</code>
        </pre>
      </div>
    );
  }
  return <div className="overview-diagram" dangerouslySetInnerHTML={{ __html: drawn.svg }} />;
}
