import { edgeStyle } from "../lib/graph-palette";

interface Props {
  counts: { type: string; count: number }[];
  enabled: ReadonlySet<string>;
  onToggle: (type: string) => void;
}

export default function EdgeToolbar({ counts, enabled, onToggle }: Props) {
  return (
    <div role="group" aria-label="Edge types" className="flex flex-wrap items-center gap-1">
      {counts.map(({ type, count }) => {
        const on = enabled.has(type);
        const s = edgeStyle(type);
        return (
          <button
            key={type}
            type="button"
            aria-pressed={on}
            data-edge-toggle={type}
            title={on ? `Hide ${type} edges` : `Show ${type} edges`}
            onClick={() => onToggle(type)}
            className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs transition-colors ${
              on
                ? "border-(--line) bg-(--bg-elev) text-(--ink) hover:bg-(--bg-2)"
                : "border-transparent bg-transparent text-(--ink-3) hover:bg-(--bg-2) hover:text-(--ink)"
            }`}
          >
            <svg width="16" height="8" aria-hidden="true">
              <line
                x1="0"
                y1="4"
                x2="16"
                y2="4"
                style={{ stroke: s.stroke, strokeWidth: 2, strokeDasharray: s.dash, opacity: on ? 1 : 0.4 }}
              />
            </svg>
            <span>{type}</span>
            <span className="text-(--ink-3) tabular-nums" data-count>
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}
