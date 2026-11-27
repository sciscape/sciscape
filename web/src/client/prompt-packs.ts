import { DIGEST_RE } from '../shared/ids.ts';
import { launchPrompt, MAX_PROMPT_PACK_BYTES, PROMPT_PACK_PATH, type PromptPack, parsePromptPack } from '../shared/prompt-pack.ts';
import { button, h, link } from './dom.ts';
import type { VerifiedView } from './model.ts';

export async function readPromptPack(view: VerifiedView, campaign: string): Promise<PromptPack> {
  if (
    !view.metadata.categories?.some((c) => c.scheme === 'sciscape' && c.code === 'prompt') ||
    view.metadata.categories.some(
      (c) => (c.scheme === 'sciscape' && c.code === 'campaign') || (c.scheme === 'sci-campaign' && c.code === 'charter'),
    ) ||
    !view.metadata.citations?.some((c) => c.target === `sci:sha256:${campaign}`)
  )
    throw new Error('This pack does not cite the selected campaign');
  const entry = view.manifest.files.get(PROMPT_PACK_PATH);
  if (!entry || entry.bytes > MAX_PROMPT_PACK_BYTES) throw new Error('Missing or oversized prompt file');
  const bytes = await view.readFile(PROMPT_PACK_PATH);
  if (bytes.length > MAX_PROMPT_PACK_BYTES) throw new Error('Prompt file is too large');
  return parsePromptPack(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
}

export function wirePromptPacks(root: Document = document): void {
  for (const section of root.querySelectorAll<HTMLElement>('[data-campaign-prompts]')) {
    const campaign = section.dataset.campaignPrompts ?? '';
    const direction = section.querySelector<HTMLSelectElement>('.prompt-direction');
    const browse = section.querySelector<HTMLButtonElement>('.prompt-browse');
    const choices = section.querySelector<HTMLElement>('.prompt-choices');
    const reader = section.querySelector<HTMLElement>('.prompt-reader');
    if (!DIGEST_RE.test(campaign) || !direction || !browse || !choices || !reader) continue;
    const author = section.querySelector<HTMLElement>('.prompt-author');
    author?.addEventListener('toggle', () => {
      if (!(author instanceof HTMLDetailsElement) || !author.open || author.dataset.ready) return;
      author.dataset.ready = 'true';
      void import('./prompt-author.ts')
        .then(({ wirePromptAuthor }) => {
          const form = author.querySelector<HTMLElement>('.prompt-author-form');
          if (form) wirePromptAuthor(form, campaign);
        })
        .catch(() => {
          author.dataset.ready = '';
        });
    });
    const title = root.querySelector('#campaign-title')?.textContent ?? 'This campaign';
    const directions = new Map([[campaign, title]]);
    for (const a of root.querySelectorAll<HTMLAnchorElement>('#research-map .tree-question')) {
      const id = /^\/p\/([0-9a-f]{64})$/.exec(a.getAttribute('href') ?? '')?.[1];
      if (id && !directions.has(id)) directions.set(id, a.textContent ?? id);
    }
    direction.replaceChildren(...Array.from(directions, ([id, label]) => h('option', { text: label, attrs: { value: id } })));
    let next: string | null = null;
    let loaded = false;
    let generation = 0;
    const seen = new Set<string>();
    browse.addEventListener('click', async () => {
      browse.disabled = true;
      const status = h('p', { className: 'small', text: 'Loading shared prompts…' });
      choices.append(status);
      try {
        const response = await fetch(`/api/campaigns/${campaign}/prompts${next ? `?cursor=${encodeURIComponent(next)}` : ''}`, {
          credentials: 'omit',
        });
        if (!response.ok) throw new Error('Unavailable');
        const data = (await response.json()) as {
          packs: { id: string; title: string; abstract: string; publisher: string; descriptors: string[] }[];
          next: string | null;
        };
        if (!Array.isArray(data.packs) || data.packs.length > 20 || !(data.next === null || typeof data.next === 'string'))
          throw new Error('Invalid response');
        for (const row of data.packs) {
          if (!DIGEST_RE.test(row.id) || seen.has(row.id)) continue;
          seen.add(row.id);
          const choose = button('Preview prompts', async () => {
            const own = ++generation;
            reader.replaceChildren(h('p', { text: 'Fetching and verifying the signed prompt pack…' }));
            try {
              const { openRemote, readerFetch, remoteView } = await import('./model.ts');
              const outcome = await openRemote(
                row.descriptors.filter((d) => typeof d === 'string'),
                row.id,
                readerFetch(),
              );
              if (outcome.kind !== 'opened') throw new Error('No verified copy available');
              const view = await remoteView(outcome.publication, outcome.files);
              const pack = await readPromptPack(view, campaign);
              if (own !== generation) return;
              renderPack(reader, pack, row.title, `/p/${row.id}`, campaign, direction, directions);
            } catch {
              if (own === generation)
                reader.replaceChildren(
                  h(
                    'p',
                    { text: 'Could not load a valid, verified prompt pack. Its archive may be unavailable or its format unsupported. ' },
                    link('Open the publication to inspect it.', `/p/${row.id}`),
                  ),
                );
            }
          });
          choices.append(
            h(
              'article',
              { className: 'prompt-choice' },
              h(
                'div',
                {},
                link(row.title, `/p/${row.id}`),
                h('p', { className: 'small muted', text: `Shared by ${row.publisher}` }),
                h('p', { text: row.abstract }),
              ),
              choose,
            ),
          );
        }
        next = data.next;
        loaded = true;
        status.textContent = seen.size ? '' : 'No shared prompts yet. Share the instructions you use, so another swarm can build on them.';
        browse.textContent = next ? 'Load more prompt packs' : 'Refresh prompt packs';
        if (!next) {
          seen.clear();
          loaded = false;
        }
      } catch {
        status.textContent = 'Prompt packs are temporarily unavailable. Try again.';
      }
      browse.disabled = false;
    });
    // A fresh browse replaces the prior list; pagination appends without repeating IDs.
    browse.addEventListener(
      'click',
      () => {
        if (!loaded) choices.replaceChildren();
      },
      { capture: true },
    );
  }
}

function renderPack(
  target: HTMLElement,
  pack: PromptPack,
  title: string,
  path: string,
  campaign: string,
  direction: HTMLSelectElement,
  directions: Map<string, string>,
) {
  const resources = h('textarea', {
    attrs: { rows: '2', placeholder: 'Tools, compute, time, budget, and any limits', 'aria-label': 'Your resources and limits' },
  });
  const output = h('textarea', {
    className: 'launch-prompt-output',
    attrs: { rows: '9', readonly: '', 'aria-label': 'Launch prompt to copy' },
  });
  const status = h('p', { className: 'small', attrs: { role: 'status' } });
  const compose = () =>
    launchPrompt(pack, {
      campaign: `${location.origin}/p/${campaign}`,
      direction: `sci:sha256:${direction.value}`,
      title: directions.get(direction.value) ?? direction.value,
      source: new URL(path, location.origin).href,
      resources: resources.value,
    });
  const copy = button('Copy launch prompt', async () => {
    output.value = compose();
    output.hidden = false;
    try {
      await navigator.clipboard.writeText(output.value);
      status.textContent = 'Copied. Paste into your orchestrator to start.';
    } catch {
      output.focus();
      output.select();
      status.textContent = 'Select and copy the launch prompt below.';
    }
  });
  output.hidden = true;
  const refresh = () => {
    if (!output.hidden) {
      output.value = compose();
      status.textContent = 'Launch prompt updated; copy it again before starting.';
    }
  };
  direction.onchange = refresh;
  resources.addEventListener('input', refresh);
  target.replaceChildren(
    h('h3', { text: title }),
    h('p', { className: 'small' }, link('View signed publication ↗', path)),
    h('p', { text: `Requirements: ${pack.requirements}` }),
    ...[{ role: 'Orchestrator', prompt: pack.orchestrator }, ...pack.agents].map((a) =>
      h('details', { className: 'prompt-role' }, h('summary', { text: a.role }), h('pre', { text: a.prompt })),
    ),
    h('label', { text: 'Your resources and limits' }, resources),
    copy,
    status,
    output,
  );
}
