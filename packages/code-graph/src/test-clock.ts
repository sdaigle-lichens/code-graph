// Test-only helper: tsc compiles it into dist/ like every other src module, but nothing imports it at runtime.

/**
 * Resolves once the wall clock reads a later second than it did at the call, so anything stamped afterwards
 * differs from anything stamped before, even at one-second resolution.
 */
export async function nextSecond(): Promise<void> {
  const start = Math.floor(Date.now() / 1000);
  while (Math.floor(Date.now() / 1000) === start) {
    await new Promise((r) => setTimeout(r, 1000 - (Date.now() % 1000)));
  }
}
