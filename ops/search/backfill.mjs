// Run with Node 22+ as a database operator. Resumable by publication digest.
import { execFileSync } from 'node:child_process';

const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
const limit = Number(process.argv[2] ?? '100');
if (!account || !token || !Number.isSafeInteger(limit) || limit < 1 || limit > 10000) {
  throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN; supply a limit from 1 to 10000.');
}

function psql(sql) {
  return execFileSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' }).trim();
}

for (let processed = 0; processed < limit;) {
  const size = Math.min(16, limit - processed);
  const rows = JSON.parse(psql(`select coalesce(json_agg(t), '[]')
    from (select * from sciscape_private.search_embedding_input() limit ${size}) t;`));
  if (!rows.length) break;
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/ai/run/@cf/baai/bge-small-en-v1.5`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: rows.map((row) => row.input), pooling: 'mean' }),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) throw new Error(`Workers AI returned HTTP ${response.status}. Retry to continue from the saved batch.`);
  const body = await response.json();
  const vectors = body.result?.data;
  if (!body.success || !Array.isArray(vectors) || vectors.length !== rows.length) {
    throw new Error('Invalid embedding batch.');
  }
  const values = rows.map((row, i) => {
    const vector = vectors[i];
    if (!/^[0-9a-f]{64}$/.test(row.id) || !Array.isArray(vector) || vector.length !== 384 ||
        !vector.every(Number.isFinite) || !vector.some((value) => value !== 0)) throw new Error('Invalid embedding row.');
    return `('${row.id}', '${JSON.stringify(vector)}')`;
  });
  psql(`insert into sciscape_private.search_embeddings (publication_id, embedding)
    values ${values.join(',')} on conflict (publication_id) do nothing;`);
  processed += rows.length;
  console.log(`Processed ${processed} publications`);
}
