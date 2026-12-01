-- Keep existing sections visible while empty. New catalog fields appear once
-- there is content to browse.
alter table sciscape_private.campaign_fields add column show_when_empty boolean not null default true;
alter table sciscape_private.campaign_fields alter column show_when_empty set default false;

insert into sciscape_private.campaign_fields (slug, name, description, display_order)
values ('linguistics', 'Linguistics', 'Language structure, use, variation, and change.', 120)
on conflict (slug) do nothing;

insert into sciscape_private.campaign_field_subjects (field_slug, scheme, code_pattern)
values ('linguistics', 'anzsrc-for-2020', '4704*')
on conflict do nothing;

create or replace function sciscape_private.campaign_field_summary(p_paper_counts jsonb)
returns jsonb
language sql stable set search_path = ''
as $$
  with field_campaign_counts as (
    select field_slug, count(*) as campaign_count,
           count(*) filter (where search_approved) as approved_campaign_count
      from sciscape_private.effective_campaign_fields
     group by field_slug
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'slug', f.slug,
      'name', f.name,
      'description', f.description,
      'display_order', f.display_order,
      'show_when_empty', f.show_when_empty,
      'subjects', coalesce((
        select jsonb_agg(jsonb_build_object('scheme', s.scheme, 'code_pattern', s.code_pattern)
                         order by s.scheme, s.code_pattern)
          from sciscape_private.campaign_field_subjects s
         where s.field_slug = f.slug
      ), '[]'::jsonb),
      'campaign_count', coalesce(fcc.campaign_count, 0),
      'approved_campaign_count', coalesce(fcc.approved_campaign_count, 0),
      'paper_count', coalesce((p_paper_counts ->> f.slug)::bigint, 0)
    ) order by f.display_order, f.slug
  ), '[]'::jsonb)
  from sciscape_private.campaign_fields f
  left join field_campaign_counts fcc on fcc.field_slug = f.slug
$$;

-- Place the already admitted untagged charters. A fresh database has neither
-- charter, and any earlier editor decision for a placement takes precedence.
do $$
declare
  placement record;
begin
  for placement in
    select charter.id, planned.field_slug, planned.reason
    from (values
      ('c72ce01170d79155b3456b4647892941bfde3fbd4f81dee6f767a4fdf74272e8', 'engineering',
       'Materials processing and structural evolution belong in Engineering.'),
      ('014bbd256f10413ed579d638e4ae7221282687577f733bed757d91d561ae2f52', 'linguistics',
       'Grammatical roles, word order, and marking belong in Linguistics.')
    ) as planned(id, field_slug, reason)
    join sciscape_private.visible_campaigns charter on charter.id = planned.id
    where not exists (
      select 1 from sciscape_private.campaign_editorial_events decision
      where decision.decision_type = 'field_placement'
        and decision.subject_id = charter.id
        and decision.target_id = planned.field_slug
    )
  loop
    perform sciscape_private.set_campaign_decision(
      'field_placement', 'approve', placement.id, placement.field_slug, placement.reason,
      'campaign field migration'
    );
  end loop;
end
$$;

-- Refresh the field counters along with the new mappings and placements.
select pg_advisory_xact_lock(hashtextextended('sciscape:campaign_field_totals', 0));
update sciscape_private.campaign_field_totals_cache set updated_at = null where singleton;
select sciscape_private.refresh_campaign_field_totals();
