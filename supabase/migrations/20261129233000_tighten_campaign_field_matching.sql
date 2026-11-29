-- Record intentional cross-field mappings so they survive the specificity rule.
insert into sciscape_private.campaign_field_subjects (field_slug, scheme, code_pattern) values
  ('mathematics', 'arxiv', 'math.MP'),
  ('mathematics', 'anzsrc-for-2020', '4902*'),
  ('astronomy', 'arxiv', 'astro-ph.EP')
on conflict do nothing;

-- Keep the most specific mappings for each signed tag. Equally specific
-- mappings keep intentional overlap. Imaging and signal-processing method
-- tags use the broad Engineering assignment only when no other field matches.
create or replace function sciscape_private.campaign_subject_matches(p_categories jsonb)
returns table(field_slug text, scheme text, code text)
language sql stable set search_path = ''
as $$
  with ranked as (
    select s.field_slug, s.scheme, c.item ->> 'code' as code,
           s.field_slug = 'engineering' and s.scheme = 'arxiv' and s.code_pattern = 'eess.*'
             and c.item ->> 'code' in ('eess.IV', 'eess.SP') as method_fallback,
           rank() over (
             partition by s.scheme, c.item ->> 'code'
             order by (s.code_pattern = c.item ->> 'code') desc, length(s.code_pattern) desc
           ) as specificity
    from jsonb_array_elements(
      case when jsonb_typeof(p_categories) = 'array' then p_categories else '[]'::jsonb end
    ) c(item)
    join sciscape_private.campaign_field_subjects s
      on (s.scheme || ':' || s.code_pattern) = any(sciscape_private.category_match_keys(jsonb_build_array(c.item)))
  ), resolved as (
    select r.field_slug, r.scheme, r.code, r.method_fallback from ranked r where r.specificity = 1
  )
  select distinct r.field_slug, r.scheme, r.code
  from resolved r
  where not r.method_fallback or not exists (select 1 from resolved other where other.field_slug <> 'engineering')
$$;

-- Invalidate field-dependent web caches when the matching rule changes.
update sciscape_private.campaign_fields set updated_at = now();
