# Dependency audit limits

The initial pnpm audit reported seven advisories. The existing lockfile update of
ESLint's `cross-spawn` within its declared range to 7.1.2 addresses the three
Windows command/argument injection advisories GHSA-ghv9-86vm-4v8m,
GHSA-m6qr-m48x-3xhh and GHSA-w3gc-668g-rf8f; this update was preserved.

The aligned Nest framework packages were updated from 12.2.0 to 12.3.0, ESLint
from 10.14.0 to 10.15.0, and typescript-eslint from 8.72.1 to 8.73.0.
`@nestjs/platform-express` 12.3.0 pins multer 2.5.0, resolving
GHSA-q7qp-rjg7-q26m. The updated ESLint and typescript-eslint dependency ranges
resolve minimatch 11.0.10, addressing GHSA-g3hv-75wg-m249 and
GHSA-c859-jr93-m5j4 without a forced major override.

After installation, `pnpm audit --prod` reported zero advisories. The full
`pnpm audit` reported one moderate advisory, with no exclusions:

- **esbuild** 0.18.20 ([GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99)):
  development dependency via `drizzle-kit > @esbuild-kit/esm-loader >
@esbuild-kit/core-utils`, which requires `~0.18.20`. The advisory concerns
  esbuild's development server and its CORS behavior; the dependency path alone
  does not establish that the server is used. The fix is 0.25.0 or later, outside
  the declared 0.x range, so no override was forced. Reassess when the upstream
  loader or drizzle-kit replaces this dependency.

Audit results are time-dependent; re-run both commands after dependency releases.
