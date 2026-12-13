---
paths:
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.js"
  - "**/*.mjs"
  - "**/*.cjs"
  - "**/*.json"
  - "**/*.css"
  - "**/*.html"
  - "**/*.yaml"
  - "**/*.yml"
  - "**/*.md"
---

# Auto lint and format

A hook runs `prettier` (via `just format-file`) on `*.ts`, `*.tsx`, `*.js`, `*.mjs`, `*.cjs`, `*.json`, `*.css`, `*.html`, `*.yaml`, `*.yml` and `*.md` after each Write/Edit and fixes style: don't run it on those files. Paths in `.prettierignore` are left alone. Run it yourself on files changed through Bash. While working, run only the type check and the tests your change affects; the full verification, `just verify`, runs once, at the landing (merge or PR), by whoever lands.
