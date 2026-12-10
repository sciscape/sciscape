// Add an environment-specific binding without committing the provisioned database ID.
import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';

const [source, destination, environment, databaseId] = process.argv.slice(2);
if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(databaseId ?? '')) {
  throw new Error('SCISCAPE_D1_SEARCH_ID must be a Cloudflare D1 UUID');
}
const parsed = ts.parseConfigFileTextToJson(source, readFileSync(source, 'utf8'));
if (parsed.error) throw new Error('Could not parse Wrangler configuration');
const config = parsed.config;
const target = config.env?.[environment];
if (!target) throw new Error('Unknown Wrangler environment');
target.d1_databases = [
  ...(target.d1_databases ?? []),
  {
    binding: 'SEARCH_INDEX',
    database_name: environment === 'production' ? 'sciscape-search' : 'sciscape-test-search',
    database_id: databaseId,
    migrations_dir: 'd1/search',
  },
];
target.triggers = { ...target.triggers, crons: [...(target.triggers?.crons ?? []), '*/5 * * * *', '* * * * *'] };
writeFileSync(destination, `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
