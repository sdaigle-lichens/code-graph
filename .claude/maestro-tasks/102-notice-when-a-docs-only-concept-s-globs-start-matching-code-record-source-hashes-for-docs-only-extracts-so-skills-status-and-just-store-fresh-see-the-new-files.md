# Notice when a docs-only concept's globs start matching code: record source hashes for docs-only extracts so skills status and just store-fresh see the new files

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Found while landing task 100 (0.3.69): concept-skills-layer went from a docs-only glob to code globs, and just store-fresh (the check just eval and just eval-as-is run first) reported the store current, so extract and apply had to be run by hand before the eval measured the new vertices. skills status showed no unextracted count for it either.

Cause, verified in the code:
- A docs-only extract (extractDocsOnly in the scribe ast-output module) writes the .ast.json without meta.files, the per-file source hashes a code extract records. unextractedChanges (the scribe unextracted module) returns null when meta.files is absent, so skills status has no unextracted block for a docs-only concept and cannot report files its globs now match.
- The ensure-store script's behindReason runs the unextracted check only when the .ast.json has vertices. A docs-only .ast.json has none, and the store holds none for it, so the vertex comparison also finds no difference and the concept reads as current.

Build:
1. A docs-only extract records meta.files too: the same scan of code files under the concept's globs that a code extract records (an empty object when the globs match no code file, which is what makes it docs-only). Keep the .ast.json byte-stability rule (no timestamps or per-run values; the first extract after this change rewrites each docs-only .ast.json once, as earlier meta changes did).
2. just store-fresh runs the unextracted check for a concept whatever its vertex count, so a docs-only concept whose globs now match code is rebuilt (extract + apply) with a store: line naming the new files, like any other concept behind its code. An old docs-only .ast.json without meta.files reads as behind with the existing 'records no source hashes (extract again)' reason, for docs-only concepts too.
3. skills status (and drift / apply --dry-run, which share the unextracted data) then report the new files for such a concept with no further change; confirm with a test.
The unextracted module must stay layer-1 safe (fs/crypto/minimatch only; the existing import-guard test). Docs: the root CLAUDE.md store-fresh paragraph, packages/code-graph/CLAUDE.md (unextracted changes, docs-only detection), the scribe-pipeline SKILL.md where it describes docs-only extract or meta.files, and docs/usage.md if it describes the unextracted fields. Version bump of the three version files together and a regenerated plugin bundle via just build (the sandbox cannot write plugin/scripts; if the worker cannot run the bundle step, say so in the done report for the lander).

## Acceptance criteria

- [ ] A docs-only extract writes meta.files (empty when no code file matches); re-extracting unchanged input leaves the .ast.json byte-identical; a test pins both.
- [ ] A test builds a docs-only concept, applies it, then changes its globs to match TypeScript files: skills status reports them as new unextracted files, and the ensure-store check names the concept as behind (with the new files) and rebuilds it, after which the store holds its vertices.
- [ ] A docs-only concept whose globs still match no code reads as current in both checks (no rebuild loop), and a pre-change docs-only .ast.json without meta.files reads as behind once, then current after the rebuild.
- [ ] just eval stays at its current pass count (7/7 at the time of writing) and its store: line is unchanged for an up-to-date store.
- [ ] The CLAUDE.md files and the scribe-pipeline SKILL.md describe the new behaviour; the three version files carry the same new version and the bundle is regenerated (by the worker or, if the sandbox blocks it, by the lander, stated in the done report).

## Touched surfaces

- packages/code-graph/src/scribe/ast-output.ts (extractDocsOnly, writeAstOutput)
- packages/code-graph/scripts/ensure-store.mjs (behindReason)
- packages/code-graph/src/scribe/unextracted.ts (only if needed; stays layer-1 safe)
- packages/code-graph/src/scribe/docs-only.test.ts, src/ensure-store.test.ts or ensure-store-cli.test.ts (new cases)
- CLAUDE.md (store-fresh paragraph)
- packages/code-graph/CLAUDE.md
- .claude/skills/scribe-pipeline/SKILL.md
- docs/usage.md (only if it describes unextracted)
- plugin/scripts/code-graph.cjs (generated bundle)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version, this task bumps)
- parallel OK with 101 (shared: version files, plugin bundle, packages/code-graph/CLAUDE.md): whichever merges second rebases, re-bumps the version above the first and regenerates the bundle

## Blocked by

None — can start immediately
