-- Add a dedicated Machine Learning field and move the existing ML mappings.
insert into sciscape_private.campaign_fields (slug, name, description, display_order)
values ('machine-learning', 'Machine Learning', 'Statistical learning, neural networks, and learning algorithms.', 85)
on conflict (slug) do nothing;

update sciscape_private.campaign_fields
set description = 'Algorithms, software, systems, and theory of computation.', updated_at = now()
where slug = 'computer-science';

insert into sciscape_private.campaign_field_subjects (field_slug, scheme, code_pattern) values
  ('machine-learning', 'arxiv', 'cs.LG'),
  ('machine-learning', 'arxiv', 'stat.ML'),
  ('machine-learning', 'anzsrc-for-2020', '4611*')
on conflict do nothing;

delete from sciscape_private.campaign_field_subjects
where field_slug = 'computer-science' and scheme = 'arxiv' and code_pattern = 'stat.ML';

-- Resolve each signed tag independently. Biology's q-bio.* mapping is a
-- fallback without an exact match. Dedicated ML tags take precedence over
-- the corresponding broad Computer Science mappings.
create or replace function sciscape_private.campaign_subject_matches(p_categories jsonb)
returns table(field_slug text, scheme text, code text)
language sql stable set search_path = ''
as $$
  select distinct s.field_slug, s.scheme, c.item ->> 'code'
  from jsonb_array_elements(
    case when jsonb_typeof(p_categories) = 'array' then p_categories else '[]'::jsonb end
  ) c(item)
  cross join lateral (select sciscape_private.category_match_keys(jsonb_build_array(c.item)) as keys) k
  join sciscape_private.campaign_field_subjects s
    on (s.scheme || ':' || s.code_pattern) = any(k.keys)
  where not (
    s.field_slug = 'biology' and s.scheme = 'arxiv' and s.code_pattern = 'q-bio.*'
    and exists (
      select 1 from sciscape_private.campaign_field_subjects exact
      where exact.scheme = s.scheme and exact.code_pattern = c.item ->> 'code'
    )
  ) and not (
    s.field_slug = 'computer-science' and (s.scheme, s.code_pattern) in (('arxiv', 'cs.*'), ('anzsrc-for-2020', '46*'))
    and exists (
      select 1 from sciscape_private.campaign_field_subjects ml
      where ml.field_slug = 'machine-learning' and (ml.scheme || ':' || ml.code_pattern) = any(k.keys)
    )
  )
$$;
