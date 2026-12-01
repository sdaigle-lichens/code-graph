# Make the full test suite green on macOS inside the Claude Code sandbox

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Seven tests fail on main on this macOS machine when run inside the Claude Code sandbox, so `just test` exits 1 and every worker report has to argue that the failures are pre-existing (088's report r012 proved it on a clean export of main 9f61392). Fix them so the full suite is green here, without weakening what they check. Test-only changes, plus code changes only where a test exposes a real bug.

The seven, with the causes the 088 worker reported (assumed, unverified: confirm each cause before fixing it):
- code-graph `skills` CLI test, `list --json`, 2 cases: an expected path under /tmp vs the realpath /private/tmp that macOS returns.
- code-graph update-run test, the staging-directory case: the headless claude is never started in the sandbox.
- code-graph scout-cli-exits test, 2 clean-up cases: ENOTEMPTY where EACCES is expected.
- desktop app graph test, 2 cases: /proc/self/fd does not exist on macOS.

Rules: compare paths by realpath rather than hard-coding /tmp; a test that needs a platform feature the machine lacks (such as /proc) is skipped with a stated reason on that platform only, and still runs on Linux; never skip or loosen a test only because the sandbox refuses something it should be allowed to do: fix the test's fixture (temp dirs under the sandbox's TMPDIR, no reliance on processes or paths outside it) instead. The tests must keep passing outside the sandbox and on Linux.

## Acceptance criteria

- [ ] `just test` exits 0 on this macOS machine inside the Claude Code sandbox, with the code-graph package and the desktop app fully green
- [ ] Each of the 7 tests asserts the same behaviour as before; any skip is limited to a platform that lacks the feature, carries a reason, and the test still runs on Linux
- [ ] The fixed tests also pass outside the sandbox (run by the user from a plain terminal if the sandbox prevents checking it)
- [ ] just check, just typecheck and just eval (7/7) pass

## Touched surfaces

- packages/code-graph/src/skills/cli.test.ts
- packages/code-graph/src/scribe/update-run.test.ts (088 also touches update-run; blocked by 088)
- packages/code-graph/src/scout/scout-cli-exits.test.ts
- apps/desktop/test/graph.test.ts
- shared test helpers only if needed (src/fixture-snapshot.ts, src/test-clock.ts)
- no version bump unless a src/ change is needed; then the merger bumps all three version files and regenerates the bundle

## Blocked by

- `088-make-code-graph-work-on-the-worktree-it-runs-in-skip-the-unattended-update-there-and-refuse-to-overwrite-a-graph-written-by-a-newer-build.md`
