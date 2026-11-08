#!/bin/sh
set -eu
: "${SCISCAPE_ENV:?Set test or production}"
: "${SUPABASE_PROJECT_REF:?Set the new Sciscape project reference}"
case "$SCISCAPE_ENV" in test|production) ;; *) exit 2 ;; esac
npm ci --ignore-scripts
npm run check
npm test
npm run build
node ops/deploy/build-edge.mjs
# Gateway and database secrets must already be supplied through protected provider settings.
supabase functions deploy api --project-ref "$SUPABASE_PROJECT_REF" --no-verify-jwt
cd web
npm ci --ignore-scripts
if [ "$SCISCAPE_ENV" = production ]; then npm run deploy -- --env production; else npm run deploy; fi
