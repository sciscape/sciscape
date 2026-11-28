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
from (
  select id, kind, campaign_id, target, decision, reason, decided_by, decided_at
  from sciscape_private.campaign_curation
  union all
  select 0, 'field', pilot.id, 'neuroscience', 'add', 'Initial Neuroscience directory', 'sciscape', null
  from (values
    ('7ef3d5e0d8a4339e1a9dd1941c71a4d0adccfd44d20044c0f1a23e334e7b141e'),
    ('c6fef5a19cfdc10222ff79abeab6bc3903cb22958f27a5f1b79d3a0b96ff8700'),
    ('eea431f0a6a19dfae4ce3c15b8d50170c617e596c8ddf97c25bbafcd0631c0aa'),
    ('b8346ed353aa99d00b9d7b22e9e509e59ecd2745f211e0f790cccf564215b70d')
  ) as pilot(id)
) decisions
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
  select child.id, child.key_x, child.canonical_id, array_agg(distinct parent.id) as parents
  from sciscape_private.campaign_identities child
  join sciscape_private.citations c on c.source_id = child.id
  join sciscape_private.campaign_identities parent on c.target_key = 'sci:sha256:' || parent.id
  where (c.relations is null or cardinality(c.relations) = 0)
    and parent.canonical_id <> child.canonical_id
  group by child.id, child.key_x, child.canonical_id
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
  join sciscape_private.campaign_identities parent on parent.id = any(c.parents) and parent.key_x = c.key_x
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
language sql stable rows 1 set search_path = ''
as $$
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
  )
  select coalesce(array_agg('sci:sha256:' || i.id), array[]::text[]),
         coalesce((select f.categories from sciscape_private.campaign_fields f where f.slug = p_scope), '[]'::jsonb)
  from descendants d join sciscape_private.campaign_identities i on i.canonical_id = d.id
$$;

create function sciscape_worker_v1.campaign_info(p_scope text)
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
  )
  select jsonb_strip_nulls(jsonb_build_object(
    'id', s.id, 'title', s.title, 'kind', s.kind,
    'canonical_id', p.id, 'canonical_title', p.title, 'reason', s.reason, 'decided_at', s.decided_at,
    'parents', coalesce((
      select jsonb_agg(jsonb_build_object('id', parent.id, 'title', parent.title) order by parent.title, parent.id)
      from edges e join sciscape_private.campaign_charters parent on parent.id = e.parent_id
      where e.child_id = p.id
    ), '[]'::jsonb),
    'children', coalesce((
      select jsonb_agg(jsonb_build_object('id', children.id, 'title', children.title) order by children.title, children.id)
      from (
        select child.id, child.title from (
          select child_id from edges where parent_id = p.id
          union
          select campaign_id from sciscape_private.campaign_field_members where slug = s.field and decision = 'add'
        ) ids
        join sciscape_private.campaign_charters child on child.id = ids.child_id
        order by child.title, child.id limit 20
      ) children
    ), '[]'::jsonb)
  ))
  from scope s left join sciscape_private.campaign_charters p on p.id = s.canonical_id
$$;
