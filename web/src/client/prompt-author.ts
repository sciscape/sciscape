import { canonicalZipChunks } from '@sci/core';
import { DIGEST_RE } from '../shared/ids.ts';
import { MAX_PROMPT_PACK_BYTES, PROMPT_PACK_PATH, type PromptPack, parsePromptPack } from '../shared/prompt-pack.ts';
import { h, link, saveBytes } from './dom.ts';

/** An unsigned draft, intentionally requiring the publisher's normal license/sign/submit workflow. */
export function promptDraftFiles(campaign: string, title: string, abstract: string, pack: PromptPack): Map<string, Uint8Array> {
  if (!DIGEST_RE.test(campaign) || !title.trim() || title.length > 300 || !abstract.trim() || abstract.length > 4000)
    throw new Error('Add a title and summary within the displayed limits.');
  const validated = parsePromptPack(pack);
  const enc = new TextEncoder();
  const payload = enc.encode(`${JSON.stringify(validated, null, 2)}\n`);
  if (payload.length > MAX_PROMPT_PACK_BYTES) throw new Error('The prompt pack exceeds 128 KiB.');
  return new Map([
    [
      'README.md',
      enc.encode(
        `# ${title.trim()}\n\n${abstract.trim()}\n\n## Requirements\n\n${validated.requirements}\n\n## Usage\n\nRole prompts are in files/prompts.json. Choose a direction in the cited campaign and set resources and limits before starting.\n\n## Provenance and review\n\nBefore publishing, describe whether these prompts were used or are proposed, credit any source packs, and document model/tool assumptions, stop conditions, and review/publication policy. Add citations to any adapted prompt packs in sci.json. Review the license with sci license before signing.\n`,
      ),
    ],
    [PROMPT_PACK_PATH, payload],
    [
      'sci.json',
      enc.encode(
        `${JSON.stringify(
          {
            title: title.trim(),
            abstract: abstract.trim(),
            categories: [{ scheme: 'sciscape', code: 'prompt' }],
            citations: [{ target: `sci:sha256:${campaign}` }],
          },
          null,
          2,
        )}\n`,
      ),
    ],
  ]);
}

export function wirePromptAuthor(container: HTMLElement, campaign: string): void {
  const form = h('form');
  const fields = [
    ['title', 'Pack title', 300, 1],
    ['abstract', 'What does this approach do?', 4000, 2],
    ['requirements', 'Required tools, data, and resources', 4000, 2],
    ['orchestrator', 'Orchestrator prompt', 24000, 6],
    ['researcher', 'Researcher prompt', 16000, 4],
    ['reviewer', 'Reviewer prompt', 16000, 4],
  ] as const;
  const inputs = new Map<string, HTMLTextAreaElement>();
  for (const [name, label, max, rows] of fields) {
    const input = h('textarea', { attrs: { name, maxlength: String(max), rows: String(rows), required: '' } });
    inputs.set(name, input);
    form.append(h('label', { text: label }, input));
  }
  const status = h('p', { attrs: { role: 'status' } });
  form.append(h('button', { text: 'Download publication draft', attrs: { type: 'submit' } }));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    try {
      const value = (key: string) => inputs.get(key)?.value ?? '';
      const files = promptDraftFiles(campaign, value('title'), value('abstract'), {
        version: 1,
        requirements: value('requirements'),
        orchestrator: value('orchestrator'),
        agents: [
          { role: 'Researcher', prompt: value('researcher') },
          { role: 'Reviewer', prompt: value('reviewer') },
        ],
      });
      const chunks = [...canonicalZipChunks(Array.from(files, ([name, data]) => ({ name, data })))];
      const bytes = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.length, 0));
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      saveBytes(bytes, 'prompt-pack-draft.zip');
      status.replaceChildren(
        'Draft downloaded. Unzip it, complete the provenance notes, then license, check, sign, publish, and submit with your SCI identity. ',
        link('Publishing instructions ↗', '/agents#sharing-reusable-swarm-prompts'),
      );
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Could not prepare the draft.';
    }
  });
  container.replaceChildren(
    h('p', {
      text: 'Share your own approach to this campaign. This prepares an unsigned SCI draft on your device; publish it with your existing identity and archive. Nothing is uploaded here.',
    }),
    form,
    status,
  );
}
