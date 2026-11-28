import { isDisplayCandidate, PngStructure } from '@sci/core';
import { renderPaper } from '@sciscape/paper';
import githubIcon from '../../public/icons/github.svg';
import globeIcon from '../../public/icons/globe.svg';
import huggingFaceIcon from '../../public/icons/huggingface.svg';
import { openRemote, readerFetch, remoteView } from './model.ts';

const accountIcons = { domain: globeIcon.replace('currentColor', '#666'), github: githubIcon, huggingface: huggingFaceIcon };

async function citationTitles(citations = []) {
  const prefix = 'sci:sha256:';
  const ids = [
    ...new Set(
      citations
        .map((c) => c.target)
        .filter((target) => /^sci:sha256:[a-f0-9]{64}$/.test(target))
        .map((target) => target.slice(prefix.length)),
    ),
  ];
  const titles = {};
  for (let i = 0; i < ids.length; i += 50) {
    const query = new URLSearchParams({ select: 'id,title', id: `in.(${ids.slice(i, i + 50).join(',')})`, limit: '50' });
    const response = await fetch(`/api/catalog/publications?${query}`, { signal: AbortSignal.timeout(4000) });
    if (!response.ok) continue;
    for (const row of await response.json()) titles[prefix + row.id] = row.title;
  }
  return titles;
}

self.onmessage = async ({ data: { id, descriptors, context } }) => {
  try {
    const result = await openRemote(descriptors, id, readerFetch());
    if (result.kind !== 'opened') throw new Error('Could not open a verified copy from the listed archives.');
    const paper = await remoteView(result.publication, result.files);
    const files = new Map([['sci.json', await paper.readFile('sci.json')]]);
    if (paper.manifest.files.has('LICENSE')) files.set('LICENSE', await paper.readFile('LICENSE'));
    for (const { path } of paper.metadata.display ?? []) {
      if (!isDisplayCandidate(path, paper.manifest.files.get(path).bytes)) throw new Error(`Unsupported display image: ${path}`);
      const bytes = await paper.readFile(path);
      const png = new PngStructure();
      png.update(bytes);
      if (!png.ok) throw new Error(`Unsupported display image: ${path}`);
      files.set(path, bytes);
    }
    self.postMessage({ status: 'Preparing pages…' });
    context.citationTitles = await citationTitles(paper.metadata.citations).catch(() => ({}));
    const bytes = await renderPaper({ ...paper, files }, context, accountIcons);
    self.postMessage({ bytes }, [bytes.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message || 'Could not open this paper.' });
  }
};
