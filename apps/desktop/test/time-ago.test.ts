import { expect, test } from "vitest";
import { timeAgo } from "../src/renderer/src/lib/time-ago";

const now = Date.parse("2026-06-15T12:00:00Z");

test.each([
  ["2026-06-15T11:59:30Z", "just now"],
  ["2026-06-15T12:05:00Z", "just now"],
  ["2026-06-15T11:59:00Z", "1 minute ago"],
  ["2026-06-15T09:30:00Z", "2 hours ago"],
  ["2026-06-14T11:00:00Z", "yesterday"],
  ["2026-06-01T12:00:00Z", "2 weeks ago"],
  ["not a date", ""],
])("%s reads as %j", (iso, expected) => {
  expect(timeAgo(iso, now)).toBe(expected);
});
