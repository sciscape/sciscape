import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const site = 'https://www.alphaxiv.org';
const assets = 'https://pdfs.assets.alphaxiv.org';
const api = 'https://api.alphaxiv.org';
const origin = process.env.SCISCAPE_ORIGIN || 'https://sciscape.io';
const maxPdf = 50 * 1024 * 1024;
const digestFormat = /^[0-9a-f]{64}$/;
const paperIdFormat = /^[0-9]{4}[.][A-Za-z0-9][A-Za-z0-9._-]{0,149}v[1-9][0-9]{0,5}$/;
const stages = ['idea', 'literature', 'experiments', 'analysis', 'writing'];
const usage = `Usage:
  node web/scripts/alphaxiv.mjs crosspost JOB.json
  node web/scripts/alphaxiv.mjs submit JOB.json [JOB.json ...]
  node web/scripts/alphaxiv.mjs link SCI_ID ALPHAXIV_URL
  node web/scripts/alphaxiv.mjs check SCI_ID ALPHAXIV_URL
  node web/scripts/alphaxiv.mjs render SCI_ID OUTPUT.pdf`;

async function request(url, options = {}) {
  return fetch(url, { redirect: 'error', signal: AbortSignal.timeout(120_000), ...options });
}

async function verifiedPdf(bytes, id) {
  if (bytes.length > maxPdf || !bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new Error('Expected a PDF of at most 50 MiB.');
  }
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false });
  try {
    const pdf = await task.promise;
    const { metadata } = await pdf.getMetadata();
    const manifest = (await pdf.getAttachments())?.['manifest.json']?.content;
    if (metadata?.get('dc:identifier') !== `sci:sha256:${id}` || !manifest || createHash('sha256').update(manifest).digest('hex') !== id) {
      throw new Error('The PDF does not contain the matching SCI identifier and manifest.');
    }
  } finally {
    await task.destroy();
  }
}

async function readPdf(response) {
  if (!response.ok || !/^application\/pdf(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
    throw new Error(`The public PDF is unavailable (HTTP ${response.status}).`);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxPdf) throw new Error('The public PDF exceeds 50 MiB.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function verifyPublicPaper(id, input) {
  const url = new URL(input);
  const match = /^\/(?:abs|pdf)\/([0-9]{4}[.][A-Za-z0-9][A-Za-z0-9._-]{0,159})$/.exec(url.pathname);
  if (url.origin !== site || url.username || url.password || !match) {
    throw new Error('Expected a public https://www.alphaxiv.org/abs/ or /pdf/ paper URL.');
  }
  const slug = match[1];
  const page = await request(`${site}/pdf/${slug}`);
  if (!page.ok) throw new Error(`AlphaXiv paper page returned HTTP ${page.status}.`);
  const html = await page.text();
  const candidates = new Set();
  for (const [, version] of html.matchAll(/https:\/\/pdfs\.assets\.alphaxiv\.org\/([A-Za-z0-9._-]+)\.pdf(?=["'\s<])/g)) {
    if (!paperIdFormat.test(version)) continue;
    if (version === slug || version.replace(/v[1-9][0-9]{0,5}$/, '') === slug) candidates.add(version);
  }
  if (candidates.size !== 1) throw new Error('AlphaXiv did not expose one public PDF version for this paper.');
  const [paperId] = candidates;
  const response = await request(`${assets}/${paperId}.pdf`);
  await verifiedPdf(await readPdf(response), id);
  return paperId;
}

async function render(id) {
  const { chromium } = await import('playwright-core');
  const executablePath = process.env.CHROME_PATH || undefined;
  const browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
  try {
    const page = await browser.newPage();
    // Read the renderer's Blob before it is passed to the PDF viewer.
    await page.addInitScript(() => {
      const createObjectURL = URL.createObjectURL;
      URL.createObjectURL = function (object) {
        if (object instanceof Blob && object.type === 'application/pdf') globalThis.sciscapePdf = object;
        return createObjectURL.call(this, object);
      };
    });
    const response = await page.goto(`${origin}/pdf/${id}`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    if (!response?.ok()) throw new Error(`Sciscape PDF page returned HTTP ${response?.status()}.`);
    await page.waitForFunction(() => Boolean(globalThis.sciscapePdf), undefined, { timeout: 120_000 });
    const encoded = await page.evaluate((limit) => {
      const blob = globalThis.sciscapePdf;
      if (blob.size > limit) throw new Error('The rendered PDF exceeds 50 MiB.');
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    }, maxPdf);
    const bytes = Buffer.from(encoded, 'base64');
    await verifiedPdf(bytes, id);
    return bytes;
  } finally {
    await browser.close();
  }
}

function database(sql, variables) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL to a Sciscape operator database connection.');
  const params = Object.entries(variables).flatMap(([name, value]) => ['-v', `${name}=${value}`]);
  const result = spawnSync(process.env.PSQL || 'psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', ...params], {
    env: { ...process.env, ALPHAXIV_API_KEY: '', PGDATABASE: url },
    input: sql,
    encoding: 'utf8',
    timeout: 25_000,
  });
  if (result.status !== 0) throw new Error(result.error?.message || result.stderr.trim() || 'Database command failed.');
  return result.stdout.trim();
}

function register(id, paperId) {
  // A repeat can confirm the same record. Replacing a version is an operator decision.
  const recorded = database(
    `
    insert into sciscape_private.alphaxiv_publications (publication_id, paper_id)
      select :'id', :'paper' where sciscape_private.publication_page_state(:'id')->>'state' = 'catalog'
      on conflict (publication_id) do update set paper_id = excluded.paper_id
      where alphaxiv_publications.paper_id = excluded.paper_id
      returning paper_id;
  `,
    { id, paper: paperId },
  );
  if (recorded !== paperId) throw new Error('Sciscape did not record the link. Check catalog visibility and any existing link.');
}

async function callTool(name, args, key) {
  const response = await request(`${api}/mcp/v1`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2025-11-25',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  if (!response.ok) throw new Error(`AlphaXiv ${name} returned HTTP ${response.status}.`);
  const body = await response.text();
  const isEventStream = response.headers.get('content-type')?.includes('text/event-stream');
  const message = isEventStream
    ? body
        .split(/\r?\n\r?\n/)
        .flatMap((event) => {
          const data = event
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart());
          return data.length ? [JSON.parse(data.join('\n'))] : [];
        })
        .find((event) => event.id === 1)
    : JSON.parse(body);
  const result = message?.result;
  const content = result?.content
    ?.filter((item) => item.type === 'text')
    .map((item) => item.text)
    .join('\n');
  if (!result || result.isError) throw new Error(`AlphaXiv ${name} did not return a successful result.`);
  return result.structuredContent ?? content;
}

// Interpret the upload recipe's URL and file body. Its shell command is never executed.
function uploadRecipe(text) {
  if (typeof text !== 'string') throw new Error('Expected AlphaXiv upload instructions as text.');
  const command = text
    .replace(/\\\r?\n/g, ' ')
    .split(/\r?\n/)
    .find((line) => /^\s*curl\s/.test(line));
  const endpoint = command?.match(/(?:^|[ "'\t])(https:\/\/(?:api|www)\.alphaxiv\.org\/[^ "'`\t<>]+)/)?.[1];
  const fileField = command?.match(/(?:^|\s)(?:-F|--form)(?:\s+|=)['"]?([A-Za-z0-9_-]+)=@/)?.[1];
  const binary = /(?:^|\s)--data-binary(?:\s+|=)['"]?@/.test(command ?? '');
  const method = command?.match(/(?:^|\s)(?:-X|--request)(?:\s+|=)['"]?([A-Za-z]+)/)?.[1];
  if (!endpoint || Boolean(fileField) === binary || (method && method !== 'POST')) {
    throw new Error('AlphaXiv returned an unsupported PDF upload recipe.');
  }
  const url = new URL(endpoint);
  if (![api, site].includes(url.origin) || url.username || url.password || url.hash || url.pathname === '/mcp/v1') {
    throw new Error('Unexpected AlphaXiv upload destination.');
  }
  return { url, fileField };
}

async function upload(bytes, id, key) {
  const { url, fileField } = uploadRecipe(await callTool('get_upload_instructions', {}, key));
  const headers = new Headers({ Authorization: `Bearer ${key}` });
  let body = bytes;
  if (fileField) {
    body = new FormData();
    body.append(fileField, new Blob([bytes], { type: 'application/pdf' }), `${id}.pdf`);
  } else {
    headers.set('Content-Type', 'application/pdf');
    headers.set('X-Filename', `${id}.pdf`);
  }
  const response = await request(url, { method: 'POST', headers, body });
  if (!response.ok) throw new Error(`AlphaXiv PDF upload returned HTTP ${response.status}.`);
  const { pdfId } = await response.json();
  if (typeof pdfId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(pdfId)) {
    throw new Error('AlphaXiv PDF upload did not return a valid pdfId.');
  }
  return pdfId;
}

function nonblank(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function jobFrom(data) {
  const { sci_id: id, attested, authors, ai_disclosure: disclosure } = data;
  if (typeof id !== 'string' || !digestFormat.test(id) || attested !== true) {
    throw new Error('A job requires a full SCI ID and attested: true.');
  }
  if (!Array.isArray(authors) || authors.length > 100 || !authors.every(nonblank)) {
    throw new Error('Provide the approved author byline, or [] for no human authors.');
  }
  if (
    !stages.every((stage) => ['ai', 'mixed', 'human'].includes(disclosure?.stages?.[stage])) ||
    disclosure.stages.writing === 'human' ||
    !Array.isArray(disclosure.tools) ||
    !disclosure.tools.length ||
    disclosure.tools.length > 10 ||
    !disclosure.tools.every(
      (tool) => tool && nonblank(tool.model) && nonblank(tool.contribution) && (tool.harness === null || nonblank(tool.harness)),
    )
  ) {
    throw new Error('Provide the AI Track stage ratings and tools from the approved AI disclosure.');
  }
  const args = {
    authors,
    ai_disclosure: {
      stages: Object.fromEntries(stages.map((stage) => [stage, disclosure.stages[stage]])),
      tools: disclosure.tools.map(({ model, harness, contribution }) => ({ model, harness, contribution })),
    },
    url_slug: `sci-${id}`,
  };
  for (const [field, maxLength] of [
    ['title', 500],
    ['abstract', 10_000],
  ]) {
    if (data[field] === undefined) continue;
    if (!nonblank(data[field]) || data[field].length > maxLength) throw new Error(`Invalid approved ${field}.`);
    args[field] = data[field];
  }
  return { id, args };
}

async function crosspost({ id, args }) {
  const directory =
    process.env.ALPHAXIV_STATE_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'sciscape', 'alphaxiv');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const receipt = join(directory, `${id}.json`);
  const lock = join(directory, `${id}.lock`);
  await mkdir(lock, { mode: 0o700 });
  try {
    const prior = await readFile(receipt, 'utf8')
      .then(JSON.parse)
      .catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
    if (prior?.url) return verifyPublicPaper(id, prior.url);
    if (prior) throw new Error(`Submission state is ${prior.status}. Check the AlphaXiv Publish dashboard for the public URL.`);
    const key = process.env.ALPHAXIV_API_KEY;
    if (!key) throw new Error('Set ALPHAXIV_API_KEY to an AlphaXiv MCP/API key.');
    const pdfId = await upload(await render(id), id, key);
    await writeFile(receipt, JSON.stringify({ status: 'awaiting_result', pdfId }), { flag: 'wx', mode: 0o600, flush: true });
    const output = await callTool('publish_paper', { ...args, pdf_id: pdfId }, key);
    const result = typeof output === 'string' ? JSON.parse(output) : output;
    if (typeof result?.status !== 'string') throw new Error('AlphaXiv returned an unrecognized publication receipt.');
    const url = result.status === 'published' && typeof result.url === 'string' ? result.url : undefined;
    const updated = join(lock, 'receipt.json');
    await writeFile(updated, JSON.stringify({ status: result.status, pdfId, url }), { mode: 0o600, flush: true });
    await rename(updated, receipt);
    if (!url) throw new Error(`AlphaXiv status is ${result.status}. See the Publish dashboard for the result.`);
    return await verifyPublicPaper(id, url);
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

async function submit(job) {
  const { id } = job;
  const state = JSON.parse(database("select sciscape_private.publication_page_state(:'id');", { id }));
  if (state.state !== 'catalog') throw new Error('The publication is unavailable on Sciscape.');
  if (state.alphaxiv_id) return state.alphaxiv_id;
  const paperId = await crosspost(job);
  register(id, paperId);
  return paperId;
}

export async function main([command, id, target, ...extra]) {
  if (command === 'crosspost' || command === 'submit') {
    const files = [id, target, ...extra].filter((file) => file !== undefined);
    if (!files.length || (command === 'crosspost' && files.length !== 1)) throw new Error(usage);
    for (const file of files) {
      const job = jobFrom(JSON.parse(await readFile(file, 'utf8')));
      const paperId = await (command === 'crosspost' ? crosspost(job) : submit(job));
      console.log(`${job.id} ${site}/abs/${paperId}`);
    }
    return;
  }
  if (!digestFormat.test(id ?? '') || !target || extra.length) throw new Error(usage);
  if (command === 'render') {
    await writeFile(target, await render(id), { flag: 'wx', mode: 0o600 });
    return;
  }
  if (command !== 'check' && command !== 'link') throw new Error(usage);
  const paperId = await verifyPublicPaper(id, target);
  if (command === 'link') register(id, paperId);
  console.log(`${site}/abs/${paperId}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
