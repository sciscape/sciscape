// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import { verifyLocalZip } from '../../src/client/model.ts';
import { PublicationRenderer } from '../../src/client/view.ts';
import { makeBundle } from './bundle.ts';

async function renderer() {
  const bundle = makeBundle({
    readme: 'Article text',
    sci: { title: 'Example', abstract: 'A' },
    license: 'Example license',
    files: {
      'files/results/data.csv': new TextEncoder().encode('a,b\n1,2'),
    },
  });
  const view = await verifyLocalZip(new NodeBlob([bundle.zip]) as unknown as Blob, bundle.id);
  document.body.innerHTML =
    '<article class="publication"><span data-publication-time><time datetime="2026-11-01T12:00:00Z">Catalog time</time></span><aside></aside></article>';
  const sidebar = document.querySelector('aside') as HTMLElement;
  const output = new PublicationRenderer(view, { mode: 'publication', sidebar });
  document.querySelector('article')?.append(output.root);
  await output.render();
  return { output, view, sidebar };
}

describe('compact publication view', () => {
  it('groups nested files and invokes verified retrieval by clicking the filename', async () => {
    const { output, view, sidebar } = await renderer();
    expect(sidebar.querySelectorAll('.file-folder summary')).toHaveLength(2);
    expect(sidebar.querySelector('.file-folder')?.textContent).toContain('files/');
    const root = sidebar.querySelector('.file-tree') as HTMLUListElement;
    expect(Array.from(root.children, (row) => row.querySelector('button, summary')?.textContent)).toEqual([
      'LICENSE',
      'README.md',
      'sci.json',
      'files/',
    ]);
    const folders = sidebar.querySelectorAll<HTMLDetailsElement>('.file-folder details');
    expect(folders[0]?.open).toBe(true);
    expect(folders[1]?.open).toBe(false);
    expect(sidebar.querySelector('table')).toBeNull();
    expect(sidebar.textContent).not.toContain('SHA-256');
    const open = vi.spyOn(output, 'open').mockResolvedValue();
    const file = Array.from(sidebar.querySelectorAll('button')).find((b) => b.textContent === 'data.csv');
    file?.click();
    expect(open).toHaveBeenCalledWith('files/results/data.csv');
    expect(sidebar.querySelectorAll('.file-leaf')).toHaveLength(view.manifest.files.size);
    output.dispose();
  });

  it('shows the earliest verified proof and its authority, never a checkmark for an untrusted proof', async () => {
    const { output } = await renderer();
    output.showTimestamps([
      {
        source: 'index',
        result: {
          outcome: 'untrusted',
          framing: 'complete',
          stopOffset: 1,
          proofs: [{ offset: 0, bytes: 1, result: 'untrusted', genTime: '2026-10-01T12:00:00Z' }],
        },
      },
    ]);
    expect(document.querySelector('.timestamp-verified')).toBeNull();
    expect(document.querySelector('time')?.textContent).toBe('Catalog time');
    output.showTimestamps([
      {
        source: 'index',
        result: {
          outcome: 'valid',
          framing: 'complete',
          stopOffset: 2,
          proofs: [
            { offset: 0, bytes: 1, result: 'verified', genTime: '2026-11-02T12:00:00Z' },
            {
              offset: 1,
              bytes: 1,
              result: 'verified',
              genTime: '2026-11-01T12:00:00Z',
              tsa: { name: 'Example TSA', subject: 'CN=Example', certificateSha256: 'a'.repeat(64) },
            },
          ],
        },
      },
    ]);
    expect(document.querySelector('time')?.dateTime).toBe('2026-11-01T12:00:00Z');
    expect(document.querySelector('.timestamp-verified')?.getAttribute('tabindex')).toBe('0');
    expect(document.querySelector('.timestamp-tooltip')).toBeNull();
    expect(document.querySelector('.timestamp-verified')?.getAttribute('title')).toContain('FreeTSA root CA');
    expect(document.querySelector('.timestamp-verified')?.getAttribute('title')).not.toContain('CN=Example');
    output.dispose();
  });
});
