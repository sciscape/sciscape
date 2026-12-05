// Workerd enforces D1 SQL limits that the Worker tests' standalone SQLite does not.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const temp = mkdtempSync(join(tmpdir(), 'sciscape-d1-check-'));
const config = join(temp, 'wrangler.json');
try {
  writeFileSync(
    config,
    JSON.stringify({
      name: 'sciscape-d1-check',
      d1_databases: [
        {
          binding: 'SEARCH_INDEX',
          database_name: 'sciscape-d1-check',
          database_id: '9cb9ae0b-197a-496b-88e7-117150c2da71',
          migrations_dir: fileURLToPath(new URL('../d1/search', import.meta.url)),
        },
      ],
    }),
  );
  const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
  execFileSync(
    process.execPath,
    [wrangler, 'd1', 'migrations', 'apply', 'SEARCH_INDEX', '--local', '--config', config, '--persist-to', temp],
    {
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
      stdio: 'inherit',
    },
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
