// The one layout of the hook's message: a short list by section, what needs the person first. Each source
// (refresh, commit, update run, pause) returns items; nothing else formats a hook message.
//
// No imports: the hook path loads this.

export type HookSection = "needs-you" | "running" | "not-finished" | "done";

export type HookItem = {
  section: HookSection;
  /** One line in plain words: what happened, or what is asked. */
  text: string;
  /** What to run, exactly as typed. For items that need the person; background work gets none. */
  command?: string;
  /** Extra lines under the item (the settings, the first time a background run starts). */
  notes?: string[];
  /** Where the details are. The message names one report, that of the first item with one. */
  report?: string;
};

const TITLES: [HookSection, string][] = [
  ["needs-you", "Needs you"],
  ["running", "Running in the background"],
  ["not-finished", "Not finished"],
  ["done", "Done"],
];

/** Error text and git output may span lines; an item never does. */
const oneLine = (s: string): string => s.replace(/\s*\n\s*/g, " ").trim();

/** `1 skill`, `2 skills`. */
export const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** The message for `items`, without empty sections; null (a silent stop) when there is none. */
export function renderHookMessage(items: HookItem[]): string | null {
  if (items.length === 0) return null;
  const blocks = ["code-graph"];
  for (const [section, title] of TITLES) {
    const lines = items
      .filter((i) => i.section === section)
      .flatMap((i) => [
        `  • ${oneLine(i.text)}`,
        ...(i.command ? [`    → ${i.command}`] : []),
        ...(i.notes ?? []).map((n) => `    ${oneLine(n)}`),
      ]);
    if (lines.length > 0) blocks.push([title, ...lines].join("\n"));
  }
  const report = items.find((i) => i.report)?.report;
  if (report) blocks.push(`Details: ${report}`);
  return blocks.join("\n\n");
}
