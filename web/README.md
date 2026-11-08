# Worker and browser reader

`src/worker.ts` renders the catalog and metadata pages and forwards only allowlisted
API routes. `src/reader.ts` verifies original publication bytes with the shared SCI
library, sanitizes Markdown and renders bounded PNG/JPEG previews. The server never
renders README content. Local file input stays offline until an explicit evidence
check. CSP forbids executable publication HTML and external automatic resources.

```sh
npm ci --prefix .. --ignore-scripts
npm run build
npm ci --ignore-scripts
npm run dev
```

Set local Wrangler secrets through `.dev.vars` (ignored): `SUPABASE_URL`,
`SUPABASE_ANON_KEY`, `GATEWAY_SECRET`. Use a test Supabase project or local services.
Production uses the separate `production` environment and protected provider secrets.
The Terraform configuration owns custom domain attachment.
