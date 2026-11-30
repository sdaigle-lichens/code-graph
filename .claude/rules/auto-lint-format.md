# Auto lint and format

A hook runs `prettier` (via `just format-file`) after every Write/Edit/MultiEdit on `*.ts`, `*.tsx`, `*.js`, `*.mjs`, `*.cjs`, `*.json`, `*.css`, `*.html`, `*.yaml`, `*.yml` and `*.md`, and fixes style in place. Don't run it on those files: no hook message means the file is clean. Paths in `.prettierignore` are left alone.

Not covered, run them yourself: files changed through Bash, type checking (`just typecheck`), tests (`just test`) and the full `just check` before finishing.
