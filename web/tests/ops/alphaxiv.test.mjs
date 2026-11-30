import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { main } from '../../scripts/alphaxiv.mjs';

const manifest = Buffer.from('SCI manifest fixture');
const id = createHash('sha256').update(manifest).digest('hex');
const paper = '2611.sci-fixturev1';
const url = `https://www.alphaxiv.org/abs/${paper}`;
const bytes = Buffer.from('%PDF-fixture');
const pdfId = '8d0e4b6a-2c1f-4a9e-b7d3-5f6a1c2e9b40';

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }));
vi.mock('playwright-core', () => ({
  chromium: {
    launch: async () => ({
      close: async () => undefined,
      newPage: async () => ({
        addInitScript: async () => undefined,
        goto: async () => ({ ok: () => true }),
        waitForFunction: async () => undefined,
        evaluate: async () => bytes.toString('base64'),
      }),
    }),
  },
}));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  getDocument: () => ({
    destroy: async () => undefined,
    promise: Promise.resolve({
      getMetadata: async () => ({ metadata: new Map([['dc:identifier', `sci:sha256:${id}`]]) }),
      getAttachments: async () => ({ 'manifest.json': { content: manifest } }),
    }),
  }),
}));

let root;
let file;
let provider;
let publishStatus;
beforeEach(async () => {
  vi.resetAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  root = await mkdtemp(join(tmpdir(), 'alphaxiv-test-'));
  file = join(root, 'approved.json');
  await writeFile(
    file,
    JSON.stringify({
      sci_id: id,
      attested: true,
      authors: [],
      ai_disclosure: {
        stages: { idea: 'mixed', literature: 'ai', experiments: 'ai', analysis: 'ai', writing: 'ai' },
        tools: [{ model: 'Test', harness: null, contribution: 'Tested the workflow' }],
      },
    }),
  );
  vi.stubEnv('ALPHAXIV_STATE_DIR', join(root, 'receipts'));
  vi.stubEnv('ALPHAXIV_API_KEY', 'mock-key');
  vi.stubEnv('DATABASE_URL', '');
  publishStatus = 'published';
  provider = vi.fn(async (input, options) => {
    const address = new URL(input);
    if (address.pathname === '/mcp/v1') {
      const rpc = JSON.parse(options.body);
      expect(new Headers(options.headers).get('Authorization')).toBe('Bearer mock-key');
      if (rpc.params.name === 'get_upload_instructions') {
        const content = [{ type: 'text', text: 'curl -X POST https://api.alphaxiv.org/mock-upload --data-binary @paper.pdf' }];
        return new Response(`data: ${JSON.stringify({ id: rpc.id, result: { content } })}\n\n`, {
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      expect(rpc.params.name).toBe('publish_paper');
      expect(rpc.params.arguments).toMatchObject({ authors: [], pdf_id: pdfId, url_slug: `sci-${id}` });
      return Response.json({ id: rpc.id, result: { structuredContent: { status: publishStatus, url } } });
    }
    if (address.pathname === '/mock-upload') {
      expect(options.body).toEqual(bytes);
      return Response.json({ pdfId });
    }
    if (address.hostname === 'www.alphaxiv.org') return new Response(`<script>"https://pdfs.assets.alphaxiv.org/${paper}.pdf"</script>`);
    if (address.hostname === 'pdfs.assets.alphaxiv.org') return new Response(bytes, { headers: { 'Content-Type': 'application/pdf' } });
    throw new Error(`Unexpected fetch to ${address.origin}`);
  });
  vi.stubGlobal('fetch', provider);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('lets an author publish and recover the verified URL without database credentials', async () => {
  await main(['crosspost', file]);
  expect(console.log).toHaveBeenLastCalledWith(`${id} ${url}`);
  expect(spawnSync).not.toHaveBeenCalled();
  provider.mockClear();
  await main(['crosspost', file]);
  expect(provider.mock.calls.map(([input]) => new URL(input).hostname)).toEqual(['www.alphaxiv.org', 'pdfs.assets.alphaxiv.org']);
});

it('records the link in operator mode and skips already linked jobs', async () => {
  vi.stubEnv('DATABASE_URL', 'postgresql:///mock');
  vi.mocked(spawnSync).mockReturnValueOnce({ status: 0, stdout: '{"state":"catalog"}' });
  vi.mocked(spawnSync).mockReturnValueOnce({ status: 0, stdout: paper });
  vi.mocked(spawnSync).mockReturnValueOnce({ status: 0, stdout: JSON.stringify({ state: 'catalog', alphaxiv_id: paper }) });
  await main(['submit', file, file]);
  expect(spawnSync.mock.calls[1][2].input).toContain('insert into sciscape_private.alphaxiv_publications');
  expect(provider.mock.calls.filter(([input]) => new URL(input).hostname === 'api.alphaxiv.org')).toHaveLength(3);
});

it('keeps an in-review submission from being restarted', async () => {
  publishStatus = 'in_review';
  await expect(main(['crosspost', file])).rejects.toThrow('in_review');
  provider.mockClear();
  await expect(main(['crosspost', file])).rejects.toThrow('in_review');
  expect(provider).not.toHaveBeenCalled();
});
