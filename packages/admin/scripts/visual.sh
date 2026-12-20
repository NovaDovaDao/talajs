#!/usr/bin/env bash
# The widget's and checkout pages' visual snapshots (src/**/visual.test.tsx), rendered on Linux
# like CI: in Playwright's Docker image (same version as the repo's), x86-64, from a copy of the
# working tree. `--update` rewrites the references; review them before committing.
#
#   pnpm --filter @talajs/admin test:visual [--update]
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
version=$(node -p "require('./packages/admin/node_modules/playwright/package.json').version")
update=""
[[ "${1:-}" == "--update" ]] && update="-u"

git ls-files -z -co --exclude-standard | tar --null -T - -cf - |
  docker run --rm -i --platform linux/amd64 -e CI=1 "mcr.microsoft.com/playwright:v${version}-noble" \
    bash -c "
      set -euo pipefail
      mkdir /w && cd /w && tar xf -
      corepack enable >/dev/null 2>&1 || npm i -g pnpm >/dev/null
      pnpm install --frozen-lockfile >/dev/null 2>&1
      cd packages/admin
      TALA_VISUAL=1 pnpm exec vitest run $update --project shop --project checkout \
        src/shop/visual.test.tsx src/checkout/visual.test.tsx >&2 || status=\$?
      tar cf - src/shop/__screenshots__ src/checkout/__screenshots__
      exit \${status:-0}
    " | tar xf - -C packages/admin
