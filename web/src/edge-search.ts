/** Full D1 search projections. Visibility has a separate, bounded freshness window. */
import { DISCOVERY_SIGNER } from './discovery.ts';
import { type Contributor, parseContributors } from './html/contributors.ts';
import { CLOCK_TOLERANCE_MS, MODERATION_MAX_AGE_MS, packSearchRows } from './search-control.ts';
import {
  matchExpression,
  type SearchDatabase,
  type SearchQuery,
  type SearchRow,
  type SearchSession,
  searchTimestamp,
} from './search-index.ts';
import { asCampaignFieldActivity, type CampaignFieldActivity } from './shared/campaign-scope.ts';
import { DIGEST_RE } from './shared/ids.ts';
import { ScopeError, UpstreamError } from './supabase.ts';

type Bind = string | number | null;
type Rule = { kind: string; value: string };
type Campaign = [id: string, canonical: string, key: string, title: string];
type Subject = { field: string; scheme: string; code: string };
type Totals = { publications: number; citations: number };
interface Graph {
  max_charters: number;
  campaigns: Campaign[];
  children: [parent: string, child: string][];
  fields: [id: string, name: string][];
  placements: [field: string, campaign: string][];
}
interface Scope {
  label: string;
  canonical_id: string | null;
  charters: Map<string, Campaign>;
}
interface EdgeState {
  projection_ready: number;
  policy_observed_at: number;
  graph_refreshed_at: number;
  max_charters: number;
  totals: string | null;
  activity: string | null;
  contributors_available: number;
}
interface EdgeRow {
  id: string;
  card: string;
  accepted_at: string;
  sort_value: number;
  signer_revoked: number;
  targets: string;
  subjects: string;
}
export interface EdgeSearchPage {
  rows: SearchRow[];
  scope?: Pick<Scope, 'label' | 'canonical_id'>;
  sidebar?: { totals: Totals | null; activity: CampaignFieldActivity | null; contributors: Contributor[] | null };
}

const VISIBLE_CAMPAIGN = `NOT EXISTS (SELECT 1 FROM search_blocks WHERE kind = 'publication' AND value = c.id)
  AND NOT EXISTS (SELECT 1 FROM search_blocks WHERE kind IN ('key','revoked') AND value = c.key_x)`;

function rulesByKind(rules: Rule[], kind: string): Set<string> {
  return new Set(rules.filter((row) => row.kind === kind).map((row) => row.value));
}

async function matchingRules(session: SearchSession, targets: Record<string, Iterable<string>>): Promise<Rule[]> {
  const candidates = Object.entries(targets).flatMap(([kind, values]) => [...new Set(values)].map((value) => [kind, value]));
  const rules: Rule[] = [];
  for (const chunk of packSearchRows(candidates)) {
    const { results } = await session
      .prepare(`SELECT b.kind, b.value FROM json_each(?) target
        CROSS JOIN search_blocks b ON b.kind = (target.value ->> '$[0]') AND b.value = (target.value ->> '$[1]')`)
      .bind(chunk)
      .all<Rule>();
    rules.push(...results);
  }
  return rules;
}

async function loadGraph(session: SearchSession, max: number): Promise<Graph> {
  const { results } = await session
    .prepare(`SELECT 'campaign' AS kind, json_array(json_array(c.id, c.canonical_id, c.key_x, c.title)) AS body
      FROM search_graph_campaigns c WHERE ${VISIBLE_CAMPAIGN}
      UNION ALL SELECT kind, body FROM search_graph_parts WHERE kind IN ('children','fields','placements')`)
    .all<{ kind: string; body: string }>();
  const part = <T>(kind: string) => results.filter((row) => row.kind === kind).flatMap((row) => JSON.parse(row.body) as T[]);
  return {
    max_charters: max,
    campaigns: part('campaign'),
    fields: part('fields'),
    children: part('children'),
    placements: part('placements'),
  };
}

function resolveScope(graph: Graph, scope: string): Scope {
  const visible = new Map(graph.campaigns.map((campaign) => [campaign[0], campaign]));
  const field = graph.fields.find(([slug]) => slug === scope);
  const requested = visible.get(scope);
  const canonical = requested && visible.get(requested[1]);
  if (!field && !canonical) throw new ScopeError('unknown_campaign_scope', 404, 'Unknown campaign or field scope.');
  const ids = new Set<string>();
  if (field) {
    for (const [slug, id] of graph.placements) if (slug === scope && visible.has(id)) ids.add(id);
  } else if (canonical) {
    const branches = new Map<string, string[]>();
    for (const [parent, child] of graph.children) {
      if (!visible.has(child)) continue;
      const group = branches.get(parent) ?? [];
      group.push(child);
      branches.set(parent, group);
    }
    // Set iteration includes newly added descendants and deduplicates joins/cycles.
    ids.add(canonical[0]);
    for (const id of ids) {
      for (const child of branches.get(id) ?? []) ids.add(child);
      if (ids.size > graph.max_charters) {
        throw new ScopeError('scope_too_large', 422, 'Campaign scope exceeds the maximum number of reachable charters.');
      }
    }
  }
  const charters = new Map<string, Campaign>();
  for (const [id, campaign] of visible) if (ids.has(campaign[1])) charters.set(id, campaign);
  if (charters.size > graph.max_charters) {
    throw new ScopeError('scope_too_large', 422, 'Campaign scope exceeds the maximum number of reachable charters.');
  }
  return {
    label: field?.[1] ?? canonical?.[3] ?? '',
    canonical_id: canonical?.[0] ?? null,
    charters,
  };
}

function policyIsFresh(at: number): boolean {
  const now = Date.now();
  return Number.isSafeInteger(at) && at > 0 && at <= now + CLOCK_TOLERANCE_MS && now - at < MODERATION_MAX_AGE_MS - CLOCK_TOLERANCE_MS;
}

function descriptorHosts(value: string): string[] {
  try {
    const host = new URL(value).hostname.toLowerCase();
    if (!host) return [];
    const keys = [host];
    for (let dot = host.indexOf('.'); dot >= 0; dot = host.indexOf('.', dot + 1)) keys.push(`*${host.slice(dot)}`);
    return keys;
  } catch {
    return [];
  }
}

export async function edgeSearch(db: SearchDatabase | undefined, query: SearchQuery, sidebar = false): Promise<EdgeSearchPage | null> {
  const { filters, sort, after, cli } = query;
  const match = filters.q ? matchExpression(filters.q, !!cli) : null;
  if (!db || (filters.q && !match) || query.limit > 101 || (after && after.backend !== 'edge' && sort !== 'latest')) {
    if (after?.backend === 'edge') throw new UpstreamError('Edge search is unavailable for this cursor');
    return null;
  }
  try {
    const session = db.withSession('first-unconstrained');
    const state = await session
      .prepare(`SELECT projection_ready, policy_observed_at, graph_refreshed_at, max_charters, contributors_available,
        CASE WHEN ? THEN totals END AS totals, CASE WHEN ? THEN activity END AS activity
        FROM search_edge_state WHERE singleton = 1`)
      .bind(+sidebar, +sidebar)
      .first<EdgeState>();
    if (!state?.projection_ready) {
      if (after?.backend === 'edge') throw new UpstreamError('Edge search is unavailable for this cursor');
      return null;
    }
    if (!policyIsFresh(state.policy_observed_at)) throw new UpstreamError('Search visibility snapshot is overdue');
    const scope = filters.campaign ? resolveScope(await loadGraph(session, state.max_charters), filters.campaign) : undefined;
    const subjectScope = scope?.canonical_id === null && filters.contributions_only !== '1' ? filters.campaign : undefined;
    const constraints = [
      'd.card IS NOT NULL',
      "NOT EXISTS (SELECT 1 FROM search_blocks WHERE kind = 'publication' AND value = d.id)",
      "NOT EXISTS (SELECT 1 FROM search_blocks WHERE kind = 'key' AND value = d.key_x)",
    ];
    const values: Bind[] = [];
    const filter = (clause: string, ...params: Bind[]) => {
      constraints.push(clause);
      values.push(...params);
    };
    const facet = (kind: string, value: string) =>
      filter('d.id IN (SELECT publication_id FROM search_matches WHERE kind = ? AND value = ?)', kind, value);
    if (match) filter('search_terms MATCH ?', match);
    if (query.asOf) filter('d.accepted_at <= ?', searchTimestamp(query.asOf));
    if (query.since) filter('d.accepted_at >= ?', searchTimestamp(query.since));
    if (query.papersOnly) filter('d.papers_only = 1');
    if (filters.prefix) filter('d.id >= ? AND d.id < ?', filters.prefix, `${filters.prefix}g`);
    if (filters.key) filter('d.key_x = ?', filters.key);
    if (filters.scheme && filters.code) facet('category', `${filters.scheme}:${filters.code}`);
    for (const tag of filters.tags ?? []) facet('tag', tag);
    if (cli?.admissionDomain) facet('account', `domain:${cli.admissionDomain}`);
    if (filters.account) {
      filter(
        `d.id IN (SELECT publication_id FROM search_matches WHERE kind IN ('account','current_account') AND value = ?)
        AND (NOT EXISTS (SELECT 1 FROM search_blocks WHERE kind = 'revoked' AND value = d.key_x)
          OR EXISTS (SELECT 1 FROM search_matches WHERE kind = 'account' AND value = ? AND publication_id = d.id))`,
        filters.account,
        filters.account,
      );
    }
    if (filters.publisher) {
      filter(
        `(EXISTS (SELECT 1 FROM json_each(d.card, '$.admission_accounts') a
          WHERE a.value ->> '$.type' = 'domain' AND instr(lower(a.value ->> '$.id'), ?) > 0)
        OR (NOT EXISTS (SELECT 1 FROM search_blocks WHERE kind = 'revoked' AND value = d.key_x)
          AND (EXISTS (SELECT 1 FROM json_each(d.card, '$.publisher_names') n WHERE instr(lower(n.value ->> '$.name'), ?) > 0)
          OR EXISTS (SELECT 1 FROM json_each(d.card, '$.current_accounts') c
            WHERE c.value ->> '$.type' = 'domain' AND instr(lower(c.value ->> '$.id'), ?) > 0))))`,
        ...Array<string>(3).fill(filters.publisher.toLowerCase()),
      );
    }
    if (scope) {
      filter('d.is_campaign = 0');
      filter(
        `d.id IN (SELECT publication_id FROM search_matches
          WHERE kind = 'charter' AND value IN (SELECT value FROM json_each(?))
          UNION SELECT publication_id FROM search_matches WHERE kind = 'field' AND value = ?)`,
        JSON.stringify([...scope.charters.keys()]),
        subjectScope ?? '',
      );
    }
    // D1 keeps net account votes in the legacy rated column.
    let score = sort === 'cited' ? 'd.cited' : sort === 'voted' ? 'd.rated' : '0';
    if (sort === 'rated') {
      // Use the origin ranking until the first full sweep has replaced every legacy row.
      const status = await session
        .prepare(`SELECT
        EXISTS (SELECT 1 FROM search_documents WHERE discovery_score IS NULL) AS warming,
        EXISTS (SELECT 1 FROM search_blocks WHERE kind IN ('key','revoked') AND value = ?) AS blocked`)
        .bind(DISCOVERY_SIGNER)
        .first<{ warming: number; blocked: number }>();
      if (!status || status.warming) return null;
      score = status.blocked ? '(-1)' : 'd.discovery_score';
    }
    if (sort === 'relevance' && match) {
      // FTS5 marks hits during the same MATCH. Score each document independently
      // so adding unrelated documents cannot change an existing cursor's rank.
      score = `4 * (length(CAST(highlight(search_terms, 0, '[', ']') AS BLOB)) > length(CAST(d.title AS BLOB))) +
        2 * (length(CAST(highlight(search_terms, 1, '[', ']') AS BLOB)) > length(CAST(d.keywords AS BLOB))) + 1`;
    }
    const ranked = score !== '0';
    const order = ranked ? 'sort_value DESC, accepted_at DESC, id DESC' : 'accepted_at DESC, id DESC';
    const boundary = after ? `WHERE (${ranked ? 'sort_value, ' : ''}accepted_at, id) < (${ranked ? '?, ' : ''}?, ?)` : '';
    if (after) {
      if (ranked) values.push(after.count ?? 0);
      values.push(searchTimestamp(after.accepted_at), after.id);
    }
    const { results } = await session
      .prepare(`
      WITH candidates AS (
        SELECT d.id, d.accepted_at, ${score} AS sort_value FROM search_documents d
        ${match ? 'JOIN search_terms ON search_terms.rowid = d.rowid' : ''}
        WHERE ${constraints.join(' AND ')}
      ), page AS MATERIALIZED (
        SELECT * FROM candidates ${boundary} ORDER BY ${order} LIMIT ?
      )
      SELECT page.*, d.card, d.targets, d.subjects,
        EXISTS (SELECT 1 FROM search_blocks WHERE kind = 'revoked' AND value = d.key_x) AS signer_revoked
      FROM page
      JOIN search_documents d ON d.id = page.id ORDER BY page.sort_value DESC, page.accepted_at DESC, page.id DESC`)
      .bind(...values, query.limit)
      .all<EdgeRow>();
    const descriptors = new Map<string, string[]>();
    const cards = results.map((row) => {
      const card = JSON.parse(row.card) as Record<string, unknown>;
      if (card.id !== row.id || !DIGEST_RE.test(row.id)) throw new UpstreamError('Invalid edge search card');
      if (Array.isArray(card.descriptors)) {
        for (const descriptor of card.descriptors) {
          if (typeof descriptor === 'string' && !descriptors.has(descriptor)) descriptors.set(descriptor, descriptorHosts(descriptor));
        }
      }
      return { row, card };
    });
    const sourceRules = await matchingRules(session, { source: descriptors.keys(), source_host: [...descriptors.values()].flat() });
    const sources = rulesByKind(sourceRules, 'source');
    const hosts = rulesByKind(sourceRules, 'source_host');
    const rows = cards.map(({ row, card }): SearchRow => {
      card.accepted_at = row.accepted_at;
      card.sort_value = row.sort_value;
      card.search_backend = 'edge';
      if (Array.isArray(card.descriptors)) {
        card.descriptors = card.descriptors.filter((value) => {
          if (typeof value !== 'string') return false;
          const candidates = descriptors.get(value);
          return candidates?.length && !sources.has(value) && !candidates.some((host) => hosts.has(host));
        });
      }
      if (row.signer_revoked) {
        card.revoked = true;
        card.current_accounts = [];
        card.publisher_names = [];
      }
      if (scope) {
        const subjects = subjectScope
          ? (JSON.parse(row.subjects) as Subject[])
              .filter(({ field }) => field === subjectScope)
              .map(({ scheme, code }) => ({ scheme, code }))
          : [];
        const campaigns = (JSON.parse(row.targets) as string[]).flatMap((id) => {
          const charter = scope.charters.get(id);
          return charter ? [{ cited_id: id, canonical_id: charter[1], title: charter[3] }] : [];
        });
        card.match_reasons = { subjects, campaigns };
      }
      return card;
    });
    let sidebarData: EdgeSearchPage['sidebar'];
    if (sidebar) {
      const activity = state.activity ? asCampaignFieldActivity(JSON.parse(state.activity)) : null;
      const campaignIds = activity?.fields.flatMap(({ campaign_id }) => (campaign_id === null ? [] : [campaign_id])) ?? [];
      if (activity && campaignIds.length) {
        const visible = await session
          .prepare(`SELECT c.id FROM search_graph_campaigns c
            WHERE c.id IN (SELECT value FROM json_each(?)) AND ${VISIBLE_CAMPAIGN}`)
          .bind(JSON.stringify(campaignIds))
          .all<{ id: string }>();
        const ids = new Set(visible.results.map(({ id }) => id));
        // A count can include papers that matched only through the hidden campaign.
        activity.fields = activity.fields.filter(({ campaign_id }) => campaign_id === null || ids.has(campaign_id));
      }
      let contributors: Contributor[] | null = null;
      if (state.contributors_available && policyIsFresh(state.graph_refreshed_at)) {
        try {
          const parts = await session
            .prepare("SELECT body FROM search_graph_parts WHERE kind = 'contributors' ORDER BY ordinal")
            .all<{ body: string }>();
          contributors = parseContributors(parts.results.flatMap(({ body }) => JSON.parse(body)));
        } catch (error) {
          if (!(error instanceof UpstreamError)) throw error;
        }
      }
      sidebarData = {
        totals: state.totals ? (JSON.parse(state.totals) as Totals) : null,
        activity,
        contributors,
      };
    }
    if (!policyIsFresh(state.policy_observed_at)) throw new UpstreamError('Search visibility snapshot expired during retrieval');
    return { rows, scope: scope && { label: scope.label, canonical_id: scope.canonical_id }, sidebar: sidebarData };
  } catch (error) {
    if (error instanceof ScopeError || error instanceof UpstreamError) throw error;
    throw new UpstreamError('Edge search temporarily unavailable');
  }
}
