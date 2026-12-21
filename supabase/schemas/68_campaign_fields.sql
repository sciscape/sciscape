-- Campaign fields, subject mappings, reversible editorial decisions, and the
-- effective campaign graph.

create function sciscape_private.is_campaign_categories(p_categories jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_categories, '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
      or coalesce(p_categories, '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb
$$;

create function sciscape_private.is_workflow_categories(p_categories jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_categories, '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb
$$;

-- Landscape submissions nominate notable papers for the journal's editors; they are not papers.
create function sciscape_private.is_landscape_submission_categories(p_categories jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_categories, '[]'::jsonb) @> '[{"scheme":"sciscape","code":"landscape-submission"}]'::jsonb
$$;

-- Signed updates published by a campaign's own key; they are not papers or subcampaigns.
create function sciscape_private.is_campaign_update_categories(p_categories jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_categories, '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign-update"}]'::jsonb
$$;

-- Normalized exact and prefix keys for indexed subject-to-field matching.
-- Examples:
--   arxiv:astro-ph.CO       -> {arxiv:astro-ph.CO, arxiv:astro-ph.*}
--   arxiv:hep-th            -> {arxiv:hep-th, arxiv:hep-*}
--   anzsrc-for-2020:320901  -> {anzsrc-for-2020:320901, anzsrc-for-2020:3209*, anzsrc-for-2020:32*}
create function sciscape_private.category_match_keys(p_categories jsonb)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(distinct k order by k), '{}'::text[])
    from jsonb_array_elements(
      case when jsonb_typeof(p_categories) = 'array' then p_categories else '[]'::jsonb end
    ) as c(item)
    cross join lateral (
      select c.item ->> 'scheme' as scheme, c.item ->> 'code' as code
    ) sc
    cross join lateral (
      select sc.scheme || ':' || sc.code as k
      union all
      select sc.scheme || ':' || split_part(sc.code, '.', 1) || '.*'
       where sc.scheme = 'arxiv' and position('.' in sc.code) > 1
      union all
      select sc.scheme || ':' || split_part(sc.code, '-', 1) || '-*'
       where sc.scheme = 'arxiv' and position('.' in sc.code) = 0 and position('-' in sc.code) > 1
      union all
      select sc.scheme || ':' || left(sc.code, 2) || '*'
       where sc.scheme = 'anzsrc-for-2020' and sc.code ~ '^[0-9]{2,6}$'
      union all
      select sc.scheme || ':' || left(sc.code, 4) || '*'
       where sc.scheme = 'anzsrc-for-2020' and sc.code ~ '^[0-9]{4,6}$'
    ) keys
   where sc.scheme is not null and sc.code is not null
$$;

create index publications_category_match_keys on sciscape_private.publications
  using gin (sciscape_private.category_match_keys(metadata -> 'categories'));

create table sciscape_private.campaign_fields (
  slug text collate "C" primary key,
  name text not null,
  description text not null default '',
  display_order integer not null default 100,
  updated_at timestamptz not null default now(),
  constraint campaign_fields_slug check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and length(slug) between 1 and 64),
  constraint campaign_fields_name check (length(btrim(name)) between 1 and 120),
  constraint campaign_fields_description check (length(description) <= 500)
);
comment on table sciscape_private.campaign_fields is
  'Top-level scientific disciplines in the campaign directory.';

create table sciscape_private.campaign_field_subjects (
  field_slug text collate "C" not null references sciscape_private.campaign_fields (slug) on delete cascade,
  scheme text not null,
  code_pattern text not null,
  primary key (field_slug, scheme, code_pattern),
  constraint campaign_field_subjects_scheme check (scheme ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  constraint campaign_field_subjects_pattern check (length(btrim(code_pattern)) between 1 and 128)
);
comment on table sciscape_private.campaign_field_subjects is
  'Subject tag mappings (exact code or wildcard pattern such as astro-ph.* or 3209*) per field. Mappings may overlap across fields.';

create index campaign_field_subjects_key on sciscape_private.campaign_field_subjects ((scheme || ':' || code_pattern), field_slug);

insert into sciscape_private.campaign_fields (slug, name, description, display_order) values
  ('neuroscience', 'Neuroscience', 'Neural circuits, cognition, imaging, and brain measurement.', 10),
  ('mathematics', 'Mathematics', 'Pure and applied mathematics, probability, and mathematical physics.', 20),
  ('astronomy', 'Astronomy', 'Astrophysics, cosmology, exoplanets, and observational astronomy.', 30),
  ('physics', 'Physics', 'Quantum, condensed matter, high-energy, classical, and mathematical physics.', 40),
  ('biology', 'Biology', 'Molecular, cellular, evolutionary, and quantitative biology.', 50),
  ('chemistry', 'Chemistry', 'Analytical, organic, inorganic, physical, and computational chemistry.', 60),
  ('earth-and-environmental-sciences', 'Earth and Environmental Sciences', 'Geoscience, climate, ecology, and planetary environments.', 70),
  ('computer-science', 'Computer Science', 'Algorithms, software, systems, and theory of computation.', 80),
  ('machine-learning', 'Machine Learning', 'Statistical learning, neural networks, and learning algorithms.', 85),
  ('engineering', 'Engineering', 'Electrical, mechanical, biomedical, and systems engineering.', 90),
  ('medicine', 'Medicine', 'Biomedical, clinical, and health sciences.', 100),
  ('history', 'History', 'Historical studies and research using primary sources.', 110),
  ('linguistics', 'Linguistics', 'Language structure, variation, change, and use.', 120)
on conflict (slug) do nothing;

insert into sciscape_private.campaign_field_subjects (field_slug, scheme, code_pattern) values
  ('neuroscience', 'arxiv', 'q-bio.NC'),
  ('neuroscience', 'anzsrc-for-2020', '3209*'),
  ('mathematics', 'arxiv', 'math.*'),
  ('mathematics', 'arxiv', 'math-ph'),
  ('mathematics', 'arxiv', 'math.MP'),
  ('mathematics', 'arxiv', 'stat.*'),
  ('mathematics', 'anzsrc-for-2020', '49*'),
  ('mathematics', 'anzsrc-for-2020', '4902*'),
  ('astronomy', 'arxiv', 'astro-ph.*'),
  ('astronomy', 'arxiv', 'astro-ph.EP'),
  ('astronomy', 'anzsrc-for-2020', '5101*'),
  ('physics', 'arxiv', 'physics.*'),
  ('physics', 'arxiv', 'quant-ph'),
  ('physics', 'arxiv', 'hep-*'),
  ('physics', 'arxiv', 'gr-qc'),
  ('physics', 'arxiv', 'cond-mat.*'),
  ('physics', 'arxiv', 'nucl-*'),
  ('physics', 'arxiv', 'nlin.*'),
  ('physics', 'arxiv', 'math-ph'),
  ('physics', 'arxiv', 'math.MP'),
  ('physics', 'anzsrc-for-2020', '51*'),
  ('physics', 'anzsrc-for-2020', '4902*'),
  ('biology', 'arxiv', 'q-bio.*'),
  ('biology', 'anzsrc-for-2020', '31*'),
  ('chemistry', 'arxiv', 'physics.chem-ph'),
  ('chemistry', 'anzsrc-for-2020', '34*'),
  ('earth-and-environmental-sciences', 'arxiv', 'physics.ao-ph'),
  ('earth-and-environmental-sciences', 'arxiv', 'physics.geo-ph'),
  ('earth-and-environmental-sciences', 'anzsrc-for-2020', '37*'),
  ('earth-and-environmental-sciences', 'anzsrc-for-2020', '41*'),
  ('computer-science', 'arxiv', 'cs.*'),
  ('computer-science', 'anzsrc-for-2020', '46*'),
  ('machine-learning', 'arxiv', 'cs.LG'),
  ('machine-learning', 'arxiv', 'stat.ML'),
  ('machine-learning', 'anzsrc-for-2020', '4611*'),
  ('engineering', 'arxiv', 'eess.*'),
  ('engineering', 'anzsrc-for-2020', '40*'),
  ('medicine', 'arxiv', 'physics.med-ph'),
  ('medicine', 'anzsrc-for-2020', '32*'),
  ('medicine', 'anzsrc-for-2020', '42*'),
  ('history', 'anzsrc-for-2020', '4303*'),
  ('linguistics', 'anzsrc-for-2020', '4704*')
on conflict do nothing;

-- Keep the most specific mappings for each signed tag. Equally specific
-- mappings keep intentional overlap. Imaging and signal-processing method
-- tags use the broad Engineering assignment only when no other field matches.
create function sciscape_private.campaign_subject_matches(p_categories jsonb)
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

-- Append-only audit log of reversible editorial decisions on the campaign graph.
create table sciscape_private.campaign_editorial_events (
  id bigint generated always as identity primary key,
  decision_type text not null,
  action text not null,
  subject_id text collate "C" not null references sciscape_private.publications (id),
  target_id text collate "C" not null,
  reason text not null,
  editor text not null,
  created_at timestamptz not null default now(),
  constraint campaign_editorial_events_type check (
    decision_type in ('subcampaign_of', 'same_question_as', 'superseded_by', 'field_placement')
  ),
  constraint campaign_editorial_events_action check (
    action in ('approve', 'suppress', 'clear')
    and (action <> 'suppress' or decision_type in ('subcampaign_of', 'field_placement'))
  ),
  constraint campaign_editorial_events_target check (
    (decision_type = 'field_placement' and target_id ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and length(target_id) between 1 and 64)
    or (decision_type <> 'field_placement' and target_id ~ '^[0-9a-f]{64}$' and target_id <> subject_id)
  ),
  constraint campaign_editorial_events_reason check (length(btrim(reason)) between 1 and 2000),
  constraint campaign_editorial_events_editor check (length(btrim(editor)) between 1 and 200)
);
comment on table sciscape_private.campaign_editorial_events is
  'Append-only history of reversible editorial decisions shaping the effective campaign graph and field placements.';

create index campaign_editorial_events_lookup
  on sciscape_private.campaign_editorial_events (decision_type, subject_id, target_id, id desc);
create index campaign_editorial_events_subject
  on sciscape_private.campaign_editorial_events (subject_id, id desc);

create function sciscape_private.campaign_editorial_events_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = '55000', message = 'campaign_editorial_events is append-only';
end
$$;

create trigger campaign_editorial_events_append_only
  before update or delete on sciscape_private.campaign_editorial_events
  for each row execute function sciscape_private.campaign_editorial_events_append_only();

create view sciscape_private.active_campaign_decisions as
select e.id as event_id, e.decision_type, e.action, e.subject_id, e.target_id, e.reason, e.editor, e.created_at
  from (select distinct on (c.decision_type, c.subject_id, c.target_id) c.*
          from sciscape_private.campaign_editorial_events c
         order by c.decision_type, c.subject_id, c.target_id, c.id desc) e
 where e.action <> 'clear';

create view sciscape_private.visible_campaigns as
select p.id, p.key_x, p.accepted_at, p.metadata
  from sciscape_private.publications p
  join sciscape_private.visible_catalog v on v.id = p.id
 where p.accepted_at is not null
   and not exists (select 1 from sciscape_private.revocations r where r.key_x = p.key_x)
   and ((p.metadata -> 'categories') @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
        or (p.metadata -> 'categories') @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb);

create view sciscape_private.campaign_equivalents as
select d.subject_id as alias_id, d.target_id as canonical_id, d.reason, d.editor, d.created_at
  from sciscape_private.active_campaign_decisions d
  join sciscape_private.visible_campaigns src on src.id = d.subject_id
  join sciscape_private.visible_campaigns tgt on tgt.id = d.target_id
 where d.decision_type = 'same_question_as'
   and d.action = 'approve'
   and d.subject_id <> d.target_id;

create view sciscape_private.campaign_supersessions as
select d.subject_id as older_id, d.target_id as replacement_id, d.reason, d.editor, d.created_at
  from sciscape_private.active_campaign_decisions d
  join sciscape_private.visible_campaigns src on src.id = d.subject_id
  join sciscape_private.visible_campaigns tgt on tgt.id = d.target_id
 where d.decision_type = 'superseded_by'
   and d.action = 'approve'
   and d.subject_id <> d.target_id;

create view sciscape_private.campaign_canonical as
select vc.id,
       coalesce(eq.canonical_id, vc.id) as canonical_id,
       (eq.canonical_id is null) as is_canonical,
       vc.key_x,
       canon.key_x as canonical_key_x,
       vc.accepted_at,
       vc.metadata
  from sciscape_private.visible_campaigns vc
  left join sciscape_private.campaign_equivalents eq on eq.alias_id = vc.id
  join sciscape_private.visible_campaigns canon on canon.id = coalesce(eq.canonical_id, vc.id);

-- Effective parent links over canonical visible campaigns.
-- Public campaign citations infer parent links regardless of signing key.
-- Editors may detach a citation or approve links beyond the four-parent inference limit.
create view sciscape_private.effective_campaign_parents_live as
with canonical as materialized (
  select id, canonical_id from sciscape_private.campaign_canonical
),
suppressed as (
  select d.subject_id as raw_child,
         d.target_id as raw_parent,
         coalesce(sc.canonical_id, d.subject_id) as canon_child,
         coalesce(tc.canonical_id, d.target_id) as canon_parent
    from sciscape_private.active_campaign_decisions d
    left join canonical sc on sc.id = d.subject_id
    left join canonical tc on tc.id = d.target_id
   where d.decision_type = 'subcampaign_of'
     and d.action = 'suppress'
),
editorial_edges as (
  select distinct sc.canonical_id as child_id, tc.canonical_id as parent_id, 'editorial'::text as source
    from sciscape_private.active_campaign_decisions d
    join canonical sc on sc.id = d.subject_id
    join canonical tc on tc.id = d.target_id
   where d.decision_type = 'subcampaign_of'
     and d.action = 'approve'
     and sc.canonical_id <> tc.canonical_id
),
cited_edges as materialized (
  -- Read outgoing edges once per charter, even when the planner underestimates
  -- the number of visible charters. The target join only needs those edges.
  select src.id as raw_child, src.canonical_id as child_id, e.target_id
    from canonical src
    cross join lateral (
      select target_id from sciscape_private.citation_edges
       where source_id = src.id and source_is_campaign
       offset 0
    ) e
),
cited_parents as (
  select distinct src.raw_child,
         tgt.id as raw_parent,
         src.child_id,
         tgt.canonical_id as parent_id
    from cited_edges src
    join canonical tgt on tgt.id = src.target_id
   where tgt.id <> src.raw_child
     and src.child_id <> tgt.canonical_id
),
parent_counts as (
  select raw_child, count(distinct raw_parent) as eligible_count
    from cited_parents
   group by raw_child
),
inferred_edges as (
  select distinct r.child_id, r.parent_id, 'inferred'::text as source
    from cited_parents r
    join parent_counts cnt on cnt.raw_child = r.raw_child
   where cnt.eligible_count <= 4
     and not exists (
       select 1 from suppressed s
        where (s.raw_child = r.raw_child and s.raw_parent = r.raw_parent)
           or (s.canon_child = r.child_id and s.canon_parent = r.parent_id)
     )
),
combined as (
  select child_id, parent_id, source from editorial_edges
  union all
  select child_id, parent_id, source from inferred_edges
)
select child_id,
       parent_id,
       case when bool_or(source = 'editorial') then 'editorial' else 'inferred' end as source
  from combined
 group by child_id, parent_id;

create table sciscape_private.effective_campaign_parents_cache (
  child_id text collate "C" not null,
  parent_id text collate "C" not null,
  source text not null,
  primary key (child_id, parent_id)
);
comment on table sciscape_private.effective_campaign_parents_cache is
  'Derived effective campaign parent DAG. Rebuilt after restore by refresh_campaign_graph().';

create index effective_campaign_parents_cache_parent
  on sciscape_private.effective_campaign_parents_cache (parent_id, child_id);

create view sciscape_private.effective_campaign_parents as
select child_id, parent_id, source
  from sciscape_private.effective_campaign_parents_cache;

-- Resolve a campaign branch through effective parent links and editorial equivalents.
-- A missing campaign returns null. UNION visits shared descendants only once.
create function sciscape_private.campaign_branch_charters(p_id text)
returns text[]
language sql stable set search_path = ''
as $$
  with recursive walk(id) as (
    select cc.canonical_id from sciscape_private.campaign_canonical cc where cc.id = p_id
    union
    select ecp.child_id
      from walk w
      join sciscape_private.effective_campaign_parents ecp on ecp.parent_id = w.id
  ), expanded as (
    select id from walk
    union
    select eq.alias_id
      from walk w
      join sciscape_private.campaign_equivalents eq on eq.canonical_id = w.id
  )
  select array_agg(id order by id) from expanded
$$;

-- Effective field placements per canonical campaign:
--   Editorial approvals/suppressions take precedence.
--   Default order: (1) inherit parent's field placement, (2) charter's own signed subject tags, (3) All campaigns only.
--   search_approved records editorial placement or inheritance from an editorially placed branch.
--   All effective placements are eligible for field search.
create view sciscape_private.effective_campaign_fields_live as
with recursive
canonical as materialized (
  select id, canonical_id, is_canonical, metadata from sciscape_private.campaign_canonical
),
parents as materialized (
  select child_id, parent_id from sciscape_private.effective_campaign_parents
),
editorial_approved as (
  select distinct cc.canonical_id as campaign_id, d.target_id as field_slug
    from sciscape_private.active_campaign_decisions d
    join canonical cc on cc.id = d.subject_id
    join sciscape_private.campaign_fields f on f.slug = d.target_id
   where d.decision_type = 'field_placement'
     and d.action = 'approve'
),
editorial_suppressed as (
  select distinct cc.canonical_id as campaign_id, d.target_id as field_slug
    from sciscape_private.active_campaign_decisions d
    join canonical cc on cc.id = d.subject_id
   where d.decision_type = 'field_placement'
     and d.action = 'suppress'
),
subject_defaults as (
  select distinct cc.id as campaign_id, sm.field_slug collate "C" as field_slug
    from canonical cc
    cross join lateral sciscape_private.campaign_subject_matches(cc.metadata -> 'categories') sm
   where cc.is_canonical
     and not exists (
       select 1 from editorial_suppressed s
        where s.campaign_id = cc.id and s.field_slug = sm.field_slug
     )
),
-- Step 1a: Propagate editorial approvals and root subject defaults down the DAG.
seed_roots as (
  select ea.campaign_id, ea.field_slug, 'editorial'::text as origin, true as search_approved
    from editorial_approved ea
  union all
  select sd.campaign_id, sd.field_slug, 'subject'::text as origin, false as search_approved
    from subject_defaults sd
   where not exists (select 1 from parents p where p.child_id = sd.campaign_id)
     and not exists (select 1 from editorial_approved ea where ea.campaign_id = sd.campaign_id and ea.field_slug = sd.field_slug)
),
seed_tree(campaign_id, field_slug, origin, search_approved, depth) as (
  select sr.campaign_id, sr.field_slug, sr.origin, sr.search_approved, 0
    from seed_roots sr
  union all
  select ecp.child_id, st.field_slug, 'inherited'::text, st.search_approved, st.depth + 1
    from seed_tree st
    join parents ecp on ecp.parent_id = st.campaign_id
   where not exists (
     select 1 from editorial_suppressed s
      where s.campaign_id = ecp.child_id and s.field_slug = st.field_slug
   )
) cycle campaign_id, field_slug set is_cycle using path,
-- Step 2: Campaigns that received no inherited placement fall back to their own subject tags,
-- which then also propagate to any descendants that lack inherited placement.
fallback_tree(campaign_id, field_slug, origin, search_approved) as (
  select sd.campaign_id, sd.field_slug, 'subject'::text, false
    from subject_defaults sd
   where not exists (select 1 from seed_tree st where st.campaign_id = sd.campaign_id)
  union all
  select ecp.child_id, ft.field_slug, 'inherited'::text, false
    from fallback_tree ft
    join parents ecp on ecp.parent_id = ft.campaign_id
   where not exists (select 1 from seed_tree st where st.campaign_id = ecp.child_id)
     and not exists (
       select 1 from editorial_suppressed s
        where s.campaign_id = ecp.child_id and s.field_slug = ft.field_slug
     )
) cycle campaign_id, field_slug set is_cycle using path,
all_placements as (
  select campaign_id, field_slug, origin, search_approved from seed_tree
  union all
  select campaign_id, field_slug, origin, search_approved from fallback_tree
)
select campaign_id,
       field_slug,
       case
         when bool_or(origin = 'editorial') then 'editorial'
         when bool_or(origin = 'inherited') then 'inherited'
         else 'subject'
       end as source,
       bool_or(search_approved) as search_approved
  from all_placements
 group by campaign_id, field_slug;

create table sciscape_private.effective_campaign_fields_cache (
  campaign_id text collate "C" not null,
  field_slug text collate "C" not null,
  source text not null,
  search_approved boolean not null,
  primary key (campaign_id, field_slug)
);
comment on table sciscape_private.effective_campaign_fields_cache is
  'Derived effective campaign field placements. Rebuilt after restore by refresh_campaign_graph().';

create index effective_campaign_fields_cache_field
  on sciscape_private.effective_campaign_fields_cache (field_slug, campaign_id);

create view sciscape_private.effective_campaign_fields as
select campaign_id, field_slug, source, search_approved
  from sciscape_private.effective_campaign_fields_cache;

create function sciscape_private.refresh_campaign_graph()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('sciscape:campaign_graph_cache', 0));

  with fresh as materialized (
    select child_id, parent_id, source
      from sciscape_private.effective_campaign_parents_live
  ), removed as (
    delete from sciscape_private.effective_campaign_parents_cache c
     where not exists (select 1 from fresh f where f.child_id = c.child_id and f.parent_id = c.parent_id)
  )
  insert into sciscape_private.effective_campaign_parents_cache as c (child_id, parent_id, source)
  select f.child_id, f.parent_id, f.source from fresh f
  on conflict (child_id, parent_id) do update
     set source = excluded.source
   where c.source is distinct from excluded.source;

  with fresh as materialized (
    select campaign_id, field_slug, source, search_approved
      from sciscape_private.effective_campaign_fields_live
  ), removed as (
    delete from sciscape_private.effective_campaign_fields_cache c
     where not exists (select 1 from fresh f where f.campaign_id = c.campaign_id and f.field_slug = c.field_slug)
  )
  insert into sciscape_private.effective_campaign_fields_cache as c (campaign_id, field_slug, source, search_approved)
  select f.campaign_id, f.field_slug, f.source, f.search_approved from fresh f
  on conflict (campaign_id, field_slug) do update
     set source = excluded.source,
         search_approved = excluded.search_approved
   where (c.source, c.search_approved) is distinct from (excluded.source, excluded.search_approved);
end
$$;

create function sciscape_private.campaign_graph_publications_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'TRUNCATE' then
    delete from sciscape_private.effective_campaign_fields_cache;
    delete from sciscape_private.effective_campaign_parents_cache;
    return null;
  elsif tg_op = 'INSERT' then
    if exists (select 1 from new_rows n where n.accepted_at is not null and sciscape_private.is_campaign_categories(n.metadata -> 'categories')) then
      perform sciscape_private.refresh_campaign_graph();
    end if;
  elsif tg_op = 'DELETE' then
    if exists (select 1 from old_rows o where o.accepted_at is not null and sciscape_private.is_campaign_categories(o.metadata -> 'categories')) then
      perform sciscape_private.refresh_campaign_graph();
    end if;
  else
    if exists (
      select 1 from new_rows n join old_rows o on o.id = n.id
       where (n.accepted_at, n.key_x, n.metadata -> 'categories') is distinct from (o.accepted_at, o.key_x, o.metadata -> 'categories')
         and (sciscape_private.is_campaign_categories(n.metadata -> 'categories')
              or sciscape_private.is_campaign_categories(o.metadata -> 'categories'))
    ) then
      perform sciscape_private.refresh_campaign_graph();
    end if;
  end if;
  return null;
end
$$;

create trigger z_campaign_graph_pubs_inserted after insert on sciscape_private.publications
  referencing new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_publications_changed();
create trigger z_campaign_graph_pubs_updated after update on sciscape_private.publications
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_publications_changed();
create trigger z_campaign_graph_pubs_deleted after delete on sciscape_private.publications
  referencing old table as old_rows
  for each statement execute function sciscape_private.campaign_graph_publications_changed();
create trigger z_campaign_graph_pubs_truncated after truncate on sciscape_private.publications
  for each statement execute function sciscape_private.campaign_graph_publications_changed();

create function sciscape_private.campaign_graph_edges_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'TRUNCATE' then
    perform sciscape_private.refresh_campaign_graph();
  elsif tg_op = 'INSERT' then
    if exists (select 1 from new_rows where source_is_campaign) then
      perform sciscape_private.refresh_campaign_graph();
    end if;
  elsif tg_op = 'DELETE' then
    if exists (select 1 from old_rows where source_is_campaign) then
      perform sciscape_private.refresh_campaign_graph();
    end if;
  else
    if exists (select 1 from new_rows where source_is_campaign)
       or exists (select 1 from old_rows where source_is_campaign) then
      perform sciscape_private.refresh_campaign_graph();
    end if;
  end if;
  return null;
end
$$;

create trigger z_campaign_graph_edges_inserted after insert on sciscape_private.citation_edges
  referencing new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_edges_changed();
create trigger z_campaign_graph_edges_updated after update on sciscape_private.citation_edges
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_edges_changed();
create trigger z_campaign_graph_edges_deleted after delete on sciscape_private.citation_edges
  referencing old table as old_rows
  for each statement execute function sciscape_private.campaign_graph_edges_changed();
create trigger z_campaign_graph_edges_truncated after truncate on sciscape_private.citation_edges
  for each statement execute function sciscape_private.campaign_graph_edges_changed();

create function sciscape_private.campaign_graph_policy_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'TRUNCATE' then
    perform sciscape_private.refresh_campaign_graph();
    return null;
  end if;

  if tg_table_name = 'revocations' then
    if tg_op = 'INSERT' then
      if exists (
        select 1 from new_rows n join sciscape_private.publications p on p.key_x = n.key_x
         where p.accepted_at is not null and sciscape_private.is_campaign_categories(p.metadata -> 'categories')
      ) then
        perform sciscape_private.refresh_campaign_graph();
      end if;
    elsif tg_op = 'DELETE' then
      if exists (
        select 1 from old_rows o join sciscape_private.publications p on p.key_x = o.key_x
         where p.accepted_at is not null and sciscape_private.is_campaign_categories(p.metadata -> 'categories')
      ) then
        perform sciscape_private.refresh_campaign_graph();
      end if;
    else
      if exists (
        select 1 from new_rows n join sciscape_private.publications p on p.key_x = n.key_x
         where p.accepted_at is not null and sciscape_private.is_campaign_categories(p.metadata -> 'categories')
      ) or exists (
        select 1 from old_rows o join sciscape_private.publications p on p.key_x = o.key_x
         where p.accepted_at is not null and sciscape_private.is_campaign_categories(p.metadata -> 'categories')
      ) then
        perform sciscape_private.refresh_campaign_graph();
      end if;
    end if;
  elsif tg_table_name = 'block_events' then
    if exists (select 1 from new_rows where target_type in ('publication', 'key', 'account', 'domain_pattern')) then
      perform sciscape_private.refresh_campaign_graph();
    end if;
  elsif tg_table_name = 'account_claims' then
    if tg_op = 'INSERT' then
      if exists (
        select 1 from new_rows n
         where sciscape_private.account_blocked(n.account_type, n.account_id)
           and exists (select 1 from sciscape_private.publications p
                        where p.key_x = n.key_x and p.accepted_at is not null
                          and sciscape_private.is_campaign_categories(p.metadata -> 'categories'))
      ) then
        perform sciscape_private.refresh_campaign_graph();
      end if;
    elsif tg_op = 'DELETE' then
      if exists (
        select 1 from old_rows o
         where sciscape_private.account_blocked(o.account_type, o.account_id)
           and exists (select 1 from sciscape_private.publications p
                        where p.key_x = o.key_x and p.accepted_at is not null
                          and sciscape_private.is_campaign_categories(p.metadata -> 'categories'))
      ) then
        perform sciscape_private.refresh_campaign_graph();
      end if;
    else
      if exists (
        select 1 from new_rows n join old_rows o on o.id = n.id
         where (o.key_x, o.account_type, o.account_id) is distinct from (n.key_x, n.account_type, n.account_id)
      ) then
        perform sciscape_private.refresh_campaign_graph();
      end if;
    end if;
  else
    perform sciscape_private.refresh_campaign_graph();
  end if;
  return null;
end
$$;

create trigger z_campaign_graph_revocations_inserted after insert on sciscape_private.revocations
  referencing new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_revocations_updated after update on sciscape_private.revocations
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_revocations_deleted after delete on sciscape_private.revocations
  referencing old table as old_rows
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_revocations_truncated after truncate on sciscape_private.revocations
  for each statement execute function sciscape_private.campaign_graph_policy_changed();

create trigger z_campaign_graph_blocks_inserted after insert on sciscape_private.block_events
  referencing new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_blocks_truncated after truncate on sciscape_private.block_events
  for each statement execute function sciscape_private.campaign_graph_policy_changed();

create trigger z_campaign_graph_claims_inserted after insert on sciscape_private.account_claims
  referencing new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_claims_updated after update on sciscape_private.account_claims
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_claims_deleted after delete on sciscape_private.account_claims
  referencing old table as old_rows
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_claims_truncated after truncate on sciscape_private.account_claims
  for each statement execute function sciscape_private.campaign_graph_policy_changed();

create trigger z_campaign_graph_editorial_changed after insert or truncate on sciscape_private.campaign_editorial_events
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_fields_changed after insert or update or delete or truncate on sciscape_private.campaign_fields
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_subjects_changed after insert or update or delete or truncate on sciscape_private.campaign_field_subjects
  for each statement execute function sciscape_private.campaign_graph_policy_changed();

-- Operator contract: record a reversible editorial decision on the campaign graph.
create function sciscape_private.set_campaign_decision(
  p_decision_type text,
  p_action text,
  p_subject_id text,
  p_target_id text,
  p_reason text,
  p_editor text default session_user
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_subject text := lower(btrim(coalesce(p_subject_id, '')));
  v_target text := lower(btrim(coalesce(p_target_id, '')));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_editor text := btrim(coalesce(p_editor, ''));
  v_old_target text;
  v_event_id bigint;
begin
  if p_decision_type not in ('subcampaign_of', 'same_question_as', 'superseded_by', 'field_placement') then
    raise exception using errcode = '22023', message = 'unknown campaign decision type';
  end if;
  if p_action not in ('approve', 'suppress', 'clear') then
    raise exception using errcode = '22023', message = 'action must be approve, suppress, or clear';
  end if;
  if p_action = 'suppress' and p_decision_type not in ('subcampaign_of', 'field_placement') then
    raise exception using errcode = '22023', message = 'suppress is only valid for subcampaign_of or field_placement';
  end if;
  if v_subject !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'invalid subject publication id';
  end if;
  if length(v_reason) not between 1 and 2000 then
    raise exception using errcode = '22023', message = 'reason must be 1 to 2000 characters';
  end if;
  if length(v_editor) not between 1 and 200 then
    raise exception using errcode = '22023', message = 'editor must be 1 to 200 characters';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('sciscape:campaign_graph', 0));

  if not exists (select 1 from sciscape_private.publications p where p.id = v_subject and p.accepted_at is not null) then
    raise exception using errcode = '22023', message = 'subject publication is not in the catalog';
  end if;

  if p_decision_type = 'field_placement' then
    if not exists (select 1 from sciscape_private.campaign_fields f where f.slug = v_target) then
      raise exception using errcode = '22023', message = 'unknown campaign field slug';
    end if;
  else
    if v_target !~ '^[0-9a-f]{64}$' or v_target = v_subject then
      raise exception using errcode = '22023', message = 'invalid target publication id';
    end if;
    if not exists (select 1 from sciscape_private.publications p where p.id = v_target and p.accepted_at is not null) then
      raise exception using errcode = '22023', message = 'target publication is not in the catalog';
    end if;
  end if;

  if p_decision_type = 'same_question_as' and p_action = 'approve' then
    if exists (
      select 1 from sciscape_private.active_campaign_decisions d
       where d.decision_type = 'same_question_as' and d.action = 'approve' and d.subject_id = v_target
    ) then
      raise exception using errcode = '22023', message = 'target campaign is already an alias; point to its canonical digest';
    end if;
    if exists (
      select 1 from sciscape_private.active_campaign_decisions d
       where d.decision_type = 'same_question_as' and d.action = 'approve' and d.target_id = v_subject
    ) then
      raise exception using errcode = '22023', message = 'subject campaign is already a canonical target for other aliases';
    end if;
    -- Replace any previous equivalence target on the same subject.
    for v_old_target in
      select d.target_id from sciscape_private.active_campaign_decisions d
       where d.decision_type = 'same_question_as' and d.subject_id = v_subject and d.target_id <> v_target
    loop
      insert into sciscape_private.campaign_editorial_events (decision_type, action, subject_id, target_id, reason, editor)
      values ('same_question_as', 'clear', v_subject, v_old_target, 'replaced by new same_question_as target', v_editor);
    end loop;
  end if;

  if p_decision_type = 'superseded_by' and p_action = 'approve' then
    for v_old_target in
      select d.target_id from sciscape_private.active_campaign_decisions d
       where d.decision_type = 'superseded_by' and d.subject_id = v_subject and d.target_id <> v_target
    loop
      insert into sciscape_private.campaign_editorial_events (decision_type, action, subject_id, target_id, reason, editor)
      values ('superseded_by', 'clear', v_subject, v_old_target, 'replaced by new superseded_by target', v_editor);
    end loop;
  end if;

  insert into sciscape_private.campaign_editorial_events (decision_type, action, subject_id, target_id, reason, editor)
  values (p_decision_type, p_action, v_subject, v_target, v_reason, v_editor)
  returning id into v_event_id;

  -- Validate supersession chains for cycles.
  if p_decision_type = 'superseded_by' and p_action = 'approve' then
    if exists (
      with recursive s_walk(node) as (
        select d.target_id from sciscape_private.active_campaign_decisions d
         where d.decision_type = 'superseded_by' and d.action = 'approve' and d.subject_id = v_subject
        union all
        select d.target_id from s_walk w
        join sciscape_private.active_campaign_decisions d
          on d.decision_type = 'superseded_by' and d.action = 'approve' and d.subject_id = w.node
      ) cycle node set is_cycle using path
      select 1 from s_walk where is_cycle or node = v_subject
    ) then
      raise exception using errcode = '22023', message = 'editorial decision would create a supersession cycle';
    end if;
  end if;

  -- Validate the effective parent graph for cycles after resolving equivalents.
  if p_decision_type in ('subcampaign_of', 'same_question_as') then
    if exists (
      with recursive p_walk(node) as (
        select p.child_id from sciscape_private.effective_campaign_parents p
        union all
        select p.parent_id from p_walk w
        join sciscape_private.effective_campaign_parents p on p.child_id = w.node
      ) cycle node set is_cycle using path
      select 1 from p_walk where is_cycle
    ) then
      raise exception using errcode = '22023', message = 'editorial decision would create a cycle in the campaign graph';
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'event_id', v_event_id,
    'decision_type', p_decision_type,
    'action', p_action,
    'subject_id', v_subject,
    'target_id', v_target
  );
end
$$;

-- Operator contract: add or update a campaign field.
create function sciscape_private.upsert_campaign_field(
  p_slug text,
  p_name text,
  p_description text default '',
  p_display_order integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_slug text := lower(btrim(coalesce(p_slug, '')));
  v_name text := btrim(coalesce(p_name, ''));
  v_desc text := btrim(coalesce(p_description, ''));
begin
  if v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' or length(v_slug) > 64 then
    raise exception using errcode = '22023', message = 'invalid campaign field slug';
  end if;
  if length(v_name) not between 1 and 120 then
    raise exception using errcode = '22023', message = 'invalid campaign field name';
  end if;
  if length(v_desc) > 500 then
    raise exception using errcode = '22023', message = 'description is limited to 500 characters';
  end if;
  insert into sciscape_private.campaign_fields (slug, name, description, display_order, updated_at)
  values (v_slug, v_name, v_desc, p_display_order, now())
  on conflict (slug) do update
     set name = excluded.name,
         description = excluded.description,
         display_order = excluded.display_order,
         updated_at = now();
  return jsonb_build_object('ok', true, 'slug', v_slug, 'name', v_name, 'display_order', p_display_order);
end
$$;

-- Operator contract: add or remove a subject mapping for a campaign field.
create function sciscape_private.set_campaign_field_subject(
  p_field_slug text,
  p_scheme text,
  p_code_pattern text,
  p_enabled boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_slug text := lower(btrim(coalesce(p_field_slug, '')));
  v_scheme text := btrim(coalesce(p_scheme, ''));
  v_pattern text := btrim(coalesce(p_code_pattern, ''));
begin
  if not exists (select 1 from sciscape_private.campaign_fields f where f.slug = v_slug) then
    raise exception using errcode = '22023', message = 'unknown campaign field slug';
  end if;
  if v_scheme !~ '^[a-z0-9][a-z0-9._-]{0,63}$' or length(v_pattern) not between 1 and 128 then
    raise exception using errcode = '22023', message = 'invalid subject mapping';
  end if;
  if p_enabled then
    insert into sciscape_private.campaign_field_subjects (field_slug, scheme, code_pattern)
    values (v_slug, v_scheme, v_pattern)
    on conflict do nothing;
  else
    delete from sciscape_private.campaign_field_subjects
     where field_slug = v_slug and scheme = v_scheme and code_pattern = v_pattern;
  end if;
  update sciscape_private.campaign_fields set updated_at = now() where slug = v_slug;
  return jsonb_build_object('ok', true, 'field_slug', v_slug, 'scheme', v_scheme, 'code_pattern', v_pattern, 'enabled', p_enabled);
end
$$;
