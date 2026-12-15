// Ported from maestro's packages/concept-skills/test/concept-skills.test.ts ("parseFrontmatterMetadata").
//
// The reader that makes the whole marker scheme safe: `metadata.version` must be told apart from a
// top-level `version`, which the flattening `parseFrontmatter` cannot do.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { frontmatterDescription, parseFrontmatter, parseFrontmatterMetadata } from "./frontmatter.js";

const fm = (...lines: string[]) => ["---", ...lines, "---", "", "# Body"].join("\n");

describe("parseFrontmatterMetadata", () => {
  it("reads a block map", () => {
    const src = fm("name: x", "metadata:", "  type: concept-skill", '  version: "1.0"');
    assert.deepEqual(parseFrontmatterMetadata(src), { type: "concept-skill", version: "1.0" });
  });

  it("reads an inline flow map", () => {
    const src = fm("name: x", "metadata: { type: concept-skill, version: 1.0 }");
    assert.deepEqual(parseFrontmatterMetadata(src), { type: "concept-skill", version: "1.0" });
  });

  it("stops at the first dedented key rather than swallowing the rest", () => {
    const src = fm("metadata:", "  type: concept-skill", "description: not-metadata");
    assert.deepEqual(parseFrontmatterMetadata(src), { type: "concept-skill" });
  });

  it("skips blank lines inside the block", () => {
    const src = fm("metadata:", "  type: concept-skill", "", '  version: "2.1"');
    assert.deepEqual(parseFrontmatterMetadata(src), { type: "concept-skill", version: "2.1" });
  });

  it("is empty when there is no metadata, or when it isn't a map", () => {
    assert.deepEqual(parseFrontmatterMetadata(fm("name: x")), {});
    assert.deepEqual(parseFrontmatterMetadata(fm("metadata: just-a-string")), {});
    assert.deepEqual(parseFrontmatterMetadata("# no frontmatter"), {});
  });

  it("reads CRLF frontmatter", () => {
    const src = ["---", "name: x", "metadata:", "  type: concept-skill", '  version: "1.4"', "---", ""].join("\r\n");
    assert.deepEqual(parseFrontmatterMetadata(src), { type: "concept-skill", version: "1.4" });
  });

  it("differs from parseFrontmatter, which flattens the block", () => {
    const src = fm("name: x", "metadata:", "  type: concept-skill");
    assert.deepEqual(parseFrontmatter(src), { name: "x", metadata: "", type: "concept-skill" });
    assert.deepEqual(parseFrontmatterMetadata(src), { type: "concept-skill" });
  });
});

describe("frontmatterDescription", () => {
  const described = (...lines: string[]) => fm(...lines, "metadata:", "  type: concept-skill");

  it("joins a wrapped plain value with one space, as a YAML reader does", () => {
    assert.equal(
      frontmatterDescription(described("description: Auth covers login.", "  Use when auth.")),
      "Auth covers login. Use when auth."
    );
  });

  it("reads a blank line inside a plain value as a newline", () => {
    assert.equal(
      frontmatterDescription(described("description: Auth.", "", "  Use when auth.")),
      "Auth.\nUse when auth."
    );
  });

  it("folds a > block and keeps line breaks in a | block", () => {
    assert.equal(frontmatterDescription(described("description: >-", "  one", "  two")), "one two");
    assert.equal(frontmatterDescription(described("description: |", "  one", "  two")), "one\ntwo");
  });

  it("drops a trailing comment from a plain value, but not a # inside a word", () => {
    assert.equal(frontmatterDescription(described("description: Auth covers login. # note")), "Auth covers login.");
    assert.equal(frontmatterDescription(described("description: C# and auth")), "C# and auth");
  });

  it("decodes the escapes of a double-quoted value and the doubled quote of a single-quoted one", () => {
    assert.equal(frontmatterDescription(described('description: "Say \\"hi\\" now."')), 'Say "hi" now.');
    assert.equal(frontmatterDescription(described("description: 'it''s fine.'")), "it's fine.");
  });

  it("ignores a nested description and reads the top-level one only", () => {
    assert.equal(
      frontmatterDescription(fm("name: x", "metadata:", "  description: nested", "description: top")),
      "top"
    );
    assert.equal(frontmatterDescription(fm("metadata:", "  description: nested")), "");
  });

  it("strips a trailing # comment after a closing quote, and keeps a # inside the quotes", () => {
    assert.equal(frontmatterDescription(described('description: "Auth covers login." # note')), "Auth covers login.");
    assert.equal(frontmatterDescription(described("description: 'Use # for tags.' # note")), "Use # for tags.");
    assert.equal(frontmatterDescription(described('description: "C # and auth" # x')), "C # and auth");
  });

  it("reads a wrapped quoted value whose comment sits on its last line", () => {
    assert.equal(
      frontmatterDescription(described('description: "Auth covers', '  login." # note')),
      "Auth covers login."
    );
  });

  it("keeps an escaped quote or backslash right before the closing quote, with or without a comment", () => {
    assert.equal(frontmatterDescription(described('description: "say \\"hi\\"" # c')), 'say "hi"');
    assert.equal(frontmatterDescription(described('description: "path ends in \\\\" # c')), "path ends in \\");
    assert.equal(frontmatterDescription(described('description: "say \\"hi\\""')), 'say "hi"');
  });

  it("falls back to the plain-value comment strip when the quote never closes", () => {
    assert.equal(frontmatterDescription(described('description: "Auth # open')), '"Auth');
  });

  it('unescapes \\n, \\t, \\", \\\\ and \\uXXXX in a double-quoted value', () => {
    assert.equal(frontmatterDescription(described('description: "a\\nb\\tc"')), "a\nb\tc");
    assert.equal(frontmatterDescription(described('description: "back\\\\slash"')), "back\\slash");
    assert.equal(frontmatterDescription(described('description: "caf\\u00e9 \\u0041"')), "café A");
    assert.equal(frontmatterDescription(described('description: "\\uD83D\\uDE00"')), "😀");
  });

  it("leaves a malformed \\u escape as written", () => {
    assert.equal(frontmatterDescription(described('description: "x \\u12 y"')), "x \\u12 y");
  });

  it("does not unescape a single-quoted or a plain value", () => {
    assert.equal(frontmatterDescription(described("description: 'a\\nb'")), "a\\nb");
    assert.equal(frontmatterDescription(described("description: a\\nb")), "a\\nb");
  });

  it("is empty when there is no description or no frontmatter", () => {
    assert.equal(frontmatterDescription(fm("name: x")), "");
    assert.equal(frontmatterDescription("# no frontmatter"), "");
  });
});

describe("parseFrontmatter", () => {
  it("strips one level of quotes and keeps everything after the first colon", () => {
    const src = fm('description: "How auth works: tokens."', "name: 'x'");
    assert.deepEqual(parseFrontmatter(src), { description: "How auth works: tokens.", name: "x" });
  });

  it("is empty without a leading frontmatter block", () => {
    assert.deepEqual(parseFrontmatter("# title\n---\nname: x\n---\n"), {});
  });
});
