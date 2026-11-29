-- Keep the combobox focused on one field and one campaign. Field prefixes
-- offer the field scope, while a complete field name can also suggest a root.
create function sciscape_worker_v1.campaign_suggestions(p_query text)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with query as (
    select lower(regexp_replace(btrim(left(coalesce(p_query, ''), 300)), '\s+', ' ', 'g')) as text
  ), matched_field as materialized (
    select f.slug, f.name, lower(f.name) = q.text or f.slug = q.text as exact_match
    from sciscape_private.campaign_fields f cross join query q
    where char_length(q.text) >= 2
      and (strpos(' ' || lower(f.name), ' ' || q.text) > 0 or starts_with(f.slug, replace(q.text, ' ', '-')))
    order by exact_match desc, starts_with(lower(f.name), q.text) desc, f.display_order, f.slug
    limit 1
  ), field_members as materialized (
    select p.campaign_id
    from matched_field f
    join sciscape_private.effective_campaign_fields p on p.field_slug = f.slug
    where f.exact_match
  ), parents as materialized (
    select child_id, parent_id from sciscape_private.effective_campaign_parents
  ), field_roots as (
    select m.campaign_id
    from field_members m
    where not exists (
      select 1 from parents e
      join field_members p on p.campaign_id = e.parent_id
      where e.child_id = m.campaign_id
    )
  ), campaign_matches as (
    select c.id, c.metadata ->> 'title' as title
    from sciscape_private.campaign_canonical c
    cross join query q
    cross join lateral (select lower(regexp_replace(c.metadata ->> 'title', '^Campaign:\s*', '', 'i')) as title) t
    left join field_roots f on f.campaign_id = c.id
    where c.is_canonical and char_length(q.text) >= 2 and nullif(btrim(t.title), '') is not null
      and (t.title = q.text or f.campaign_id is not null or (
        char_length(q.text) >= 4 and strpos(' ' || regexp_replace(t.title, '[^[:alnum:]]+', ' ', 'g'), ' ' || q.text) > 0
      ))
    order by t.title = q.text desc, (f.campaign_id is not null) desc,
             exists (select 1 from parents p where p.child_id = c.id),
             starts_with(t.title, q.text) desc, c.accepted_at desc, c.id
    limit 1
  ), suggestions as (
    select f.slug as scope, f.name as label, 1 as position from matched_field f
    union all
    select id, title, 2 from campaign_matches
  )
  select coalesce(jsonb_agg(jsonb_build_object('scope', scope, 'label', label) order by position), '[]'::jsonb)
  from suggestions
$$;

revoke all on function sciscape_worker_v1.campaign_suggestions(text) from public, anon, authenticated, service_role;
grant execute on function sciscape_worker_v1.campaign_suggestions(text) to anon, authenticated, service_role;
