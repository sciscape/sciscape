import { html, type SafeHtml } from './html/html.ts';
import { type Supabase, UpstreamError } from './supabase.ts';

// Match sciscape_private.discovery_scores. Replicates and comparison runs are independent.
export const DISCOVERY_SIGNER = 'Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY';
const DIMENSIONS = ['Consequence', 'Surprise', 'Leverage', 'Insight', 'Wow'];

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export async function discoveryRating(sb: Supabase, id: string): Promise<SafeHtml | null> {
  const [row] = await sb.catalog('ratings', [
    ['publication_id', `eq.${id}`],
    ['key_x', `eq.${DISCOVERY_SIGNER}`],
    ['model', 'eq.gpt-6.2-sol'],
    ['rubric', 'eq.discovery/0.1'],
    ['select', 'assessment'],
    ['limit', '1'],
  ]);
  if (!row) return null;
  const assessment = row.assessment;
  if (!record(assessment) || !record(assessment.scores)) throw new UpstreamError('Invalid discovery rating');
  const scores = assessment.scores;
  const bars = DIMENSIONS.map((label) => {
    const item = scores[label.toLowerCase()];
    if (!record(item)) throw new UpstreamError('Missing discovery dimension');
    const { score, reason } = item;
    if (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > 4 || typeof reason !== 'string' || !reason.trim()) {
      throw new UpstreamError('Invalid discovery dimension');
    }
    return html`<details name="discovery"><summary><span>${label}</span>
<span class="discovery-track" aria-hidden="true">${[1, 2, 3, 4].map((n) => (n <= score ? html`<i class="filled"></i>` : html`<i></i>`))}</span>
<span class="discovery-value">${score}<span class="sr-only"> out of 4</span></span></summary><p>${reason}</p></details>`;
  });
  return html`<section class="discovery" aria-label="Discovery rating"><h2>Rated by GPT-6.2 Sol</h2>${bars}</section>`;
}
