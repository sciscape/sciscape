-- SciScape editorial metadata. Publication IDs, signed references, and public
-- direct-citation counts retain their existing meaning.
create view sciscape_private.campaign_fields as
select slug, title, jsonb_agg(jsonb_build_object('scheme', scheme, 'code', code) order by scheme, code) as categories
from (values
  ('neuroscience', 'Neuroscience', 'arxiv', array[
    'q-bio.NC'
  ]),
  ('neuroscience', 'Neuroscience', 'anzsrc-for-2020', array[
    '3209', '320904', '520202', '520203', '320901', '320902', '320903', '320905',
    '320906', '320907', '320999'
  ]),
  ('mathematics', 'Mathematics', 'arxiv', array[
    'math.AC', 'math.AG', 'math.AP', 'math.AT', 'math.CA', 'math.CO', 'math.CT', 'math.CV',
    'math.DG', 'math.DS', 'math.FA', 'math.GM', 'math.GN', 'math.GR', 'math.GT', 'math.HO',
    'math.IT', 'math.KT', 'math.LO', 'math.MG', 'math.MP', 'math.NA', 'math.NT', 'math.OA',
    'math.OC', 'math.PR', 'math.QA', 'math.RA', 'math.RT', 'math.SG', 'math.SP', 'math.ST',
    'math-ph'
  ]),
  ('mathematics', 'Mathematics', 'anzsrc-for-2020', array[
    '49', '4901', '490101', '490102', '490103', '490104', '490105', '490106',
    '490107', '490108', '490109', '490199', '4902', '490201', '490202', '490203',
    '490204', '490205', '490206', '490299', '4903', '490301', '490302', '490303',
    '490304', '490399', '4904', '490401', '490402', '490403', '490404', '490405',
    '490406', '490407', '490408', '490409', '490410', '490411', '490412', '490499',
    '4905', '490501', '490502', '490503', '490504', '490505', '490506', '490507',
    '490508', '490509', '490510', '490511', '490599', '4999', '499999'
  ]),
  ('astronomy', 'Astronomy', 'arxiv', array[
    'astro-ph', 'astro-ph.CO', 'astro-ph.EP', 'astro-ph.GA', 'astro-ph.HE', 'astro-ph.IM', 'astro-ph.SR'
  ]),
  ('astronomy', 'Astronomy', 'anzsrc-for-2020', array[
    '5101', '510101', '510102', '510103', '510104', '510105', '510106', '510107',
    '510108', '510109', '510199'
  ]),
  ('physics', 'Physics', 'arxiv', array[
    'astro-ph.CO', 'astro-ph.EP', 'astro-ph.GA', 'astro-ph.HE', 'astro-ph.IM', 'astro-ph.SR', 'cond-mat.dis-nn', 'cond-mat.mes-hall',
    'cond-mat.mtrl-sci', 'cond-mat.other', 'cond-mat.quant-gas', 'cond-mat.soft', 'cond-mat.stat-mech', 'cond-mat.str-el', 'cond-mat.supr-con', 'gr-qc',
    'hep-ex', 'hep-lat', 'hep-ph', 'hep-th', 'math-ph', 'nlin.AO', 'nlin.CD', 'nlin.CG',
    'nlin.PS', 'nlin.SI', 'nucl-ex', 'nucl-th', 'physics.acc-ph', 'physics.ao-ph', 'physics.app-ph', 'physics.atm-clus',
    'physics.atom-ph', 'physics.bio-ph', 'physics.chem-ph', 'physics.class-ph', 'physics.comp-ph', 'physics.data-an', 'physics.ed-ph', 'physics.flu-dyn',
    'physics.gen-ph', 'physics.geo-ph', 'physics.hist-ph', 'physics.ins-det', 'physics.med-ph', 'physics.optics', 'physics.plasm-ph', 'physics.pop-ph',
    'physics.soc-ph', 'physics.space-ph', 'quant-ph', 'math.MP', 'astro-ph'
  ]),
  ('physics', 'Physics', 'anzsrc-for-2020', array[
    '51', '5101', '510101', '510102', '510103', '510104', '510105', '510106',
    '510107', '510108', '510109', '510199', '5102', '510201', '510202', '510203',
    '510204', '510205', '510299', '5103', '510301', '510302', '510303', '510304',
    '510399', '5104', '510401', '510402', '510403', '510404', '510405', '510406',
    '510407', '510499', '5105', '510501', '510502', '510599', '5106', '510601',
    '510602', '510699', '5107', '510701', '510702', '510703', '510799', '5108',
    '510801', '510802', '510803', '510804', '510805', '510899', '5109', '510901',
    '510902', '510903', '510904', '510905', '510906', '510999', '5110', '511001',
    '511002', '511003', '511099', '5199', '519901', '519999'
  ])
) as fields(slug, title, scheme, codes)
cross join lateral unnest(codes) as code
group by slug, title;

create view sciscape_private.campaign_curation_current as
select distinct on (kind, campaign_id, target)
  id, kind, campaign_id, target, decision, reason, decided_by, decided_at
from sciscape_private.campaign_curation
order by kind, campaign_id, target, id desc;

create view sciscape_private.campaign_charters as
select p.id, p.key_x, p.metadata ->> 'title' as title
from sciscape_private.publications p
join sciscape_private.visible_catalog v on v.id = p.id
where p.accepted_at is not null
  and (p.metadata -> 'categories' @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
    or p.metadata -> 'categories' @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
  and not exists (select 1 from sciscape_private.revocations r where r.key_x = p.key_x);

create view sciscape_private.campaign_identities as
select p.id, p.key_x, p.title, coalesce(primary_charter.id, p.id) as canonical_id,
       case when primary_charter.id is not null then e.reason end as reason,
       case when primary_charter.id is not null then e.decided_at end as decided_at
from sciscape_private.campaign_charters p
left join sciscape_private.campaign_curation_current e
  on e.kind = 'same' and e.campaign_id = p.id and e.decision = 'add'
left join sciscape_private.campaign_charters primary_charter on primary_charter.id = e.target;

create view sciscape_private.campaign_parents as
with cited as (
  select child.id, child.canonical_id, array_agg(distinct parent.id) as parents
  from sciscape_private.campaign_identities child
  join sciscape_private.citations c on c.source_id = child.id
  join sciscape_private.campaign_identities parent
    on c.target_key like 'sci:sha256:%' and parent.id = substr(c.target_key, 12) and parent.key_x = child.key_x
  join sciscape_private.campaign_charters canonical_parent
    on canonical_parent.id = parent.canonical_id and canonical_parent.key_x = child.key_x
  where (c.relations is null or cardinality(c.relations) = 0)
    and parent.canonical_id <> child.canonical_id
  group by child.id, child.canonical_id
  having count(distinct parent.id) <= 4
), overrides as (
  -- Apply the latest decision to the logical pair, even if it was entered
  -- against an equivalent charter.
  select distinct on (child.canonical_id, parent.canonical_id)
    child.canonical_id as child_id, parent.canonical_id as parent_id, e.decision
  from sciscape_private.campaign_curation_current e
  join sciscape_private.campaign_identities child on child.id = e.campaign_id
  join sciscape_private.campaign_identities parent on parent.id = e.target
  where e.kind = 'parent' and child.canonical_id <> parent.canonical_id
  order by child.canonical_id, parent.canonical_id, e.id desc
), inferred as (
  select distinct c.canonical_id as child_id, parent.canonical_id as parent_id
  from cited c
  join sciscape_private.campaign_identities parent on parent.id = any(c.parents)
)
select child_id, parent_id from overrides where decision = 'add'
union
select i.child_id, i.parent_id from inferred i
where not exists (select 1 from overrides o where o.child_id = i.child_id and o.parent_id = i.parent_id and o.decision = 'remove');

create view sciscape_private.campaign_field_members as
select distinct on (e.target, c.canonical_id) e.target as slug, c.canonical_id as campaign_id, e.decision
from sciscape_private.campaign_curation_current e
join sciscape_private.campaign_identities c on c.id = e.campaign_id
join sciscape_private.campaign_fields f on f.slug = e.target
where e.kind = 'field'
order by e.target, c.canonical_id, e.id desc;

-- Only operators can change curation. Serialize edits and check the effective
-- graph after canonicalization, including automatically inferred edges.
create function sciscape_private.curate_campaign(
  p_kind text, p_campaign_id text, p_target text, p_decision text, p_reason text
) returns bigint
language plpgsql volatile security definer set search_path = ''
as $$
declare
  event_id bigint;
begin
  lock table sciscape_private.campaign_curation in share row exclusive mode;
  if p_decision = 'add' and (
    not exists (select 1 from sciscape_private.campaign_charters where id = p_campaign_id)
    or case when p_kind = 'field'
      then not exists (select 1 from sciscape_private.campaign_fields where slug = p_target)
      else not exists (select 1 from sciscape_private.campaign_charters where id = p_target) end
  ) then
    raise exception 'Curation needs public, unrevoked campaigns and a recognized target' using errcode = '22023';
  end if;
  if p_kind = 'parent' and p_decision = 'add' and exists (
    select 1 from sciscape_private.campaign_identities c, sciscape_private.campaign_identities p
    where c.id = p_campaign_id and p.id = p_target and c.canonical_id = p.canonical_id
  ) then
    raise exception 'A campaign cannot parent itself' using errcode = '22023';
  end if;
  insert into sciscape_private.campaign_curation (kind, campaign_id, target, decision, reason)
  values (p_kind, p_campaign_id, p_target, p_decision, p_reason) returning id into event_id;
  if p_kind = 'same' and p_decision = 'add' and exists (
    select 1 from sciscape_private.campaign_curation_current e
    join sciscape_private.campaign_curation_current other
      on other.kind = 'same' and other.decision = 'add'
      and ((other.campaign_id = e.campaign_id and other.target <> e.target) or other.campaign_id = e.target)
    where e.kind = 'same' and e.decision = 'add'
  ) then
    raise exception 'Equivalent charters must point directly to one canonical charter' using errcode = '22023';
  end if;
  if p_kind <> 'field' and exists (
    with recursive edges as materialized (
      select child_id, parent_id from sciscape_private.campaign_parents
    ), reach(child_id, parent_id) as (
      select child_id, parent_id from edges
      union
      select r.child_id, e.parent_id from reach r join edges e on e.child_id = r.parent_id
    )
    select 1 from reach where child_id = parent_id
  ) then
    raise exception 'This edit would create a campaign cycle' using errcode = '22023';
  end if;
  return event_id;
end
$$;

create function sciscape_private.campaign_search_scope(p_scope text)
returns table (target_keys text[], categories jsonb)
language plpgsql stable rows 1 set search_path = ''
as $$
begin
  with recursive edges as materialized (
    select child_id, parent_id from sciscape_private.campaign_parents
  ), descendants(id) as (
    (
      select campaign_id from sciscape_private.campaign_field_members where slug = p_scope and decision = 'add'
      union
      select canonical_id from sciscape_private.campaign_identities where id = p_scope
    )
    union
    select e.child_id from descendants d join edges e on e.parent_id = d.id
  ), reachable as materialized (
    select id from descendants limit 1001
  )
  select array(
    select 'sci:sha256:' || i.id
    from reachable d join sciscape_private.campaign_identities i on i.canonical_id = d.id
    limit 1001
  ), coalesce((select f.categories from sciscape_private.campaign_fields f where f.slug = p_scope), '[]'::jsonb)
  into target_keys, categories;
  if cardinality(target_keys) > 1000 then
    raise exception 'Campaign scope exceeds 1000 charter targets' using errcode = '54000';
  end if;
  return next;
end
$$;

create function sciscape_worker_v1.campaign_info(p_scope text, p_after text default null)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with scope as (
    select i.id, i.title, i.canonical_id, i.reason, i.decided_at,
      null::text as field, 'campaign' as kind
    from sciscape_private.campaign_identities i where i.id = p_scope
    union all
    select f.slug, f.title, null, null, null, f.slug, 'field'
    from sciscape_private.campaign_fields f where f.slug = p_scope
  ), edges as materialized (
    select child_id, parent_id from sciscape_private.campaign_parents
    where exists (select 1 from scope where kind = 'campaign')
  ), children as materialized (
    select child.id, child.title
    from scope s cross join lateral (
      select child_id from edges where parent_id = s.canonical_id
      union
      select campaign_id from sciscape_private.campaign_field_members where slug = s.field and decision = 'add'
    ) ids
    join sciscape_private.campaign_charters child on child.id = ids.child_id
    where p_after is null or child.id > p_after
    order by child.id
    limit 21
  )
  select jsonb_strip_nulls(jsonb_build_object(
    'id', s.id, 'title', s.title, 'kind', s.kind,
    'canonical_id', p.id, 'canonical_title', p.title, 'reason', s.reason, 'decided_at', s.decided_at,
    'parents', coalesce((
      select jsonb_agg(jsonb_build_object('id', parent.id, 'title', parent.title) order by parent.title, parent.id)
      from edges e join sciscape_private.campaign_charters parent on parent.id = e.parent_id
      where e.child_id = p.id
    ), '[]'::jsonb),
    'equivalents', coalesce((
      select jsonb_agg(jsonb_build_object('id', alias.id, 'title', alias.title) order by alias.id)
      from sciscape_private.campaign_identities alias where alias.canonical_id = p.id and alias.id <> p.id
    ), '[]'::jsonb),
    'children', coalesce((
      select jsonb_agg(jsonb_build_object('id', page.id, 'title', page.title) order by page.id)
      from (select id, title from children order by id limit 20) page
    ), '[]'::jsonb),
    'next_child_cursor', case when (select count(*) from children) > 20
      then (select id from children order by id offset 19 limit 1) end
  ))
  from scope s left join sciscape_private.campaign_charters p on p.id = s.canonical_id
$$;
