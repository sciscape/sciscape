/** Shared types and validation for scientific fields, campaign scopes, and match reasons. */
import { DIGEST_RE, isDigest } from './ids.ts';

export const FIELD_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_FIELD_SLUG_LENGTH = 64;

export function isFieldSlug(value: string): boolean {
  return value.length >= 1 && value.length <= MAX_FIELD_SLUG_LENGTH && FIELD_SLUG_RE.test(value);
}

export function isCampaignScope(value: string): boolean {
  return DIGEST_RE.test(value) || isFieldSlug(value);
}

export interface CampaignScopeSuggestion {
  scope: string;
  label: string;
}

export function isCampaignScopeSuggestion(value: unknown): value is CampaignScopeSuggestion {
  if (!value || typeof value !== 'object') return false;
  const { scope, label } = value as Partial<CampaignScopeSuggestion>;
  return typeof scope === 'string' && isCampaignScope(scope) && typeof label === 'string' && label.trim().length > 0;
}

export interface FieldSubjectMapping {
  scheme: string;
  code_pattern: string;
}

export interface CampaignField {
  slug: string;
  name: string;
  description: string;
  display_order: number;
  subjects: FieldSubjectMapping[];
  campaign_count: number;
  approved_campaign_count: number;
  paper_count?: number;
}

export interface CampaignFieldActivity {
  hours: 24;
  fields: { slug: string; name: string; papers: number; campaign_id: string | null; campaign_title: string | null }[];
}

export const FIELD_ACTIVITY_LIMIT = 5;

export function asCampaignFieldActivity(value: unknown): CampaignFieldActivity | null {
  if (!value || typeof value !== 'object') return null;
  const { hours, active_fields, fields: legacyFields } = value as Partial<CampaignFieldActivity> & { active_fields?: unknown };
  const fields = active_fields ?? legacyFields;
  if (
    hours !== 24 ||
    !Array.isArray(fields) ||
    fields.length > FIELD_ACTIVITY_LIMIT ||
    fields.some(
      (field) =>
        !field ||
        typeof field.slug !== 'string' ||
        !isFieldSlug(field.slug) ||
        typeof field.name !== 'string' ||
        !Number.isSafeInteger(field.papers) ||
        field.papers < 1 ||
        !(
          (field.campaign_id === null && field.campaign_title === null) ||
          (isDigest(field.campaign_id) && typeof field.campaign_title === 'string')
        ),
    )
  ) {
    return null;
  }
  return { hours, fields };
}

export interface EditorialLink {
  id: string;
  title: string;
  reason?: string;
  editor?: string;
  created_at?: string;
}

export interface CampaignFieldPlacement {
  slug: string;
  name: string;
  source: 'editorial' | 'inherited' | 'subject';
  search_approved: boolean;
}

export interface CampaignChildSummary {
  id: string;
  title: string;
  abstract: string;
  citing_papers: number;
  campaign_activity_at: string;
  accepted_at: string;
  source: 'editorial' | 'inferred';
}

export interface CampaignUpdateSummary {
  id: string;
  title: string;
  abstract: string;
  accepted_at: string;
  proven_at: string | null;
}

export interface CampaignLatestUpdate extends CampaignUpdateSummary {
  descriptors: string[];
}

export interface CampaignInfo {
  id: string;
  title: string;
  abstract: string;
  canonical_id: string;
  canonical_title: string;
  is_canonical: boolean;
  same_question_as: {
    canonical_id: string;
    canonical_title: string;
    reason: string;
    editor: string;
    created_at: string;
  } | null;
  equivalents: EditorialLink[];
  superseded_by: EditorialLink | null;
  supersedes: EditorialLink[];
  fields: CampaignFieldPlacement[];
  parents: { id: string; title: string; source: 'editorial' | 'inferred' }[];
  children: CampaignChildSummary[];
  has_more_children: boolean;
  canonical_citing_papers: number;
  latest_update?: CampaignLatestUpdate | null;
  updates?: CampaignUpdateSummary[];
  update_count?: number;
}

export interface CampaignMatchReason {
  cited_id: string;
  canonical_id: string;
  title: string;
}

export interface MatchReasons {
  subjects: { scheme: string; code: string }[];
  campaigns: CampaignMatchReason[];
}

export function asMatchReasons(value: unknown): MatchReasons | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  const subjects = Array.isArray(o.subjects)
    ? o.subjects.filter(
        (s): s is { scheme: string; code: string } =>
          !!s &&
          typeof s === 'object' &&
          typeof (s as { scheme?: unknown }).scheme === 'string' &&
          typeof (s as { code?: unknown }).code === 'string',
      )
    : [];
  const campaigns = Array.isArray(o.campaigns)
    ? o.campaigns.filter(
        (c): c is CampaignMatchReason =>
          !!c &&
          typeof c === 'object' &&
          typeof (c as { cited_id?: unknown }).cited_id === 'string' &&
          typeof (c as { canonical_id?: unknown }).canonical_id === 'string' &&
          typeof (c as { title?: unknown }).title === 'string',
      )
    : [];
  if (!subjects.length && !campaigns.length) return null;
  return { subjects, campaigns };
}
