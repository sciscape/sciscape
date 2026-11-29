-- Campaign fields, reversible editorial graph decisions, discovery RPCs, and
-- scoped campaign/field catalog search.

insert into sciscape_private.settings (key, value) values
  ('campaign_scope', '{"max_charters": 500}')
on conflict (key) do nothing;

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
  ('computer-science', 'Computer Science', 'Algorithms, machine learning, systems, and theory of computation.', 80),
  ('engineering', 'Engineering', 'Electrical, mechanical, biomedical, and systems engineering.', 90),
  ('medicine', 'Medicine', 'Biomedical, clinical, and health sciences.', 100)
on conflict (slug) do nothing;

insert into sciscape_private.campaign_field_subjects (field_slug, scheme, code_pattern) values
  ('neuroscience', 'arxiv', 'q-bio.NC'),
  ('neuroscience', 'anzsrc-for-2020', '3209*'),
  ('mathematics', 'arxiv', 'math.*'),
  ('mathematics', 'arxiv', 'math-ph'),
  ('mathematics', 'anzsrc-for-2020', '49*'),
  ('astronomy', 'arxiv', 'astro-ph.*'),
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
  ('earth-and-environmental-sciences', 'arxiv', 'astro-ph.EP'),
  ('earth-and-environmental-sciences', 'anzsrc-for-2020', '37*'),
  ('earth-and-environmental-sciences', 'anzsrc-for-2020', '41*'),
  ('computer-science', 'arxiv', 'cs.*'),
  ('computer-science', 'arxiv', 'stat.ML'),
  ('computer-science', 'anzsrc-for-2020', '46*'),
  ('engineering', 'arxiv', 'eess.*'),
  ('engineering', 'anzsrc-for-2020', '40*'),
  ('medicine', 'arxiv', 'physics.med-ph'),
  ('medicine', 'anzsrc-for-2020', '32*'),
  ('medicine', 'anzsrc-for-2020', '42*')
on conflict do nothing;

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
 where not exists (select 1 from sciscape_private.revocations r where r.key_x = p.key_x)
   and (coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
        or coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb);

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
create view sciscape_private.effective_campaign_parents as
with suppressed as (
  select d.subject_id as raw_child,
         d.target_id as raw_parent,
         coalesce(sc.canonical_id, d.subject_id) as canon_child,
         coalesce(tc.canonical_id, d.target_id) as canon_parent
    from sciscape_private.active_campaign_decisions d
    left join sciscape_private.campaign_canonical sc on sc.id = d.subject_id
    left join sciscape_private.campaign_canonical tc on tc.id = d.target_id
   where d.decision_type = 'subcampaign_of'
     and d.action = 'suppress'
),
editorial_edges as (
  select distinct sc.canonical_id as child_id, tc.canonical_id as parent_id, 'editorial'::text as source
    from sciscape_private.active_campaign_decisions d
    join sciscape_private.campaign_canonical sc on sc.id = d.subject_id
    join sciscape_private.campaign_canonical tc on tc.id = d.target_id
   where d.decision_type = 'subcampaign_of'
     and d.action = 'approve'
     and sc.canonical_id <> tc.canonical_id
),
cited_parents as (
  select distinct src.id as raw_child,
         tgt.id as raw_parent,
         src.canonical_id as child_id,
         tgt.canonical_id as parent_id
    from sciscape_private.citations c
    join sciscape_private.campaign_canonical src on src.id = c.source_id
    join sciscape_private.campaign_canonical tgt on tgt.id = substr(c.target_key, 12)
   where c.target_key like 'sci:sha256:%'
     and tgt.id <> src.id
     and src.canonical_id <> tgt.canonical_id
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

-- Effective field placements per canonical campaign:
--   Editorial approvals/suppressions take precedence.
--   Default order: (1) inherit parent's field placement, (2) charter's own signed subject tags, (3) All campaigns only.
--   search_approved is true iff the campaign is editorially approved for that field or descends from an approved branch.
create view sciscape_private.effective_campaign_fields as
with recursive
editorial_approved as (
  select distinct cc.canonical_id as campaign_id, d.target_id as field_slug
    from sciscape_private.active_campaign_decisions d
    join sciscape_private.campaign_canonical cc on cc.id = d.subject_id
    join sciscape_private.campaign_fields f on f.slug = d.target_id
   where d.decision_type = 'field_placement'
     and d.action = 'approve'
),
editorial_suppressed as (
  select distinct cc.canonical_id as campaign_id, d.target_id as field_slug
    from sciscape_private.active_campaign_decisions d
    join sciscape_private.campaign_canonical cc on cc.id = d.subject_id
   where d.decision_type = 'field_placement'
     and d.action = 'suppress'
),
subject_defaults as (
  select distinct cc.id as campaign_id, cfs.field_slug
    from sciscape_private.campaign_canonical cc
    join sciscape_private.campaign_field_subjects cfs
      on (cfs.scheme || ':' || cfs.code_pattern) = any(sciscape_private.category_match_keys(cc.metadata -> 'categories'))
   where cc.is_canonical
     and not exists (
       select 1 from editorial_suppressed s
        where s.campaign_id = cc.id and s.field_slug = cfs.field_slug
     )
),
-- Step 1a: Propagate editorial approvals and root subject defaults down the DAG.
seed_roots as (
  select ea.campaign_id, ea.field_slug, 'editorial'::text as origin, true as search_approved
    from editorial_approved ea
  union all
  select sd.campaign_id, sd.field_slug, 'subject'::text as origin, false as search_approved
    from subject_defaults sd
   where not exists (select 1 from sciscape_private.effective_campaign_parents p where p.child_id = sd.campaign_id)
     and not exists (select 1 from editorial_approved ea where ea.campaign_id = sd.campaign_id and ea.field_slug = sd.field_slug)
),
seed_tree(campaign_id, field_slug, origin, search_approved, depth) as (
  select sr.campaign_id, sr.field_slug, sr.origin, sr.search_approved, 0
    from seed_roots sr
  union all
  select ecp.child_id, st.field_slug, 'inherited'::text, st.search_approved, st.depth + 1
    from seed_tree st
    join sciscape_private.effective_campaign_parents ecp on ecp.parent_id = st.campaign_id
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
    join sciscape_private.effective_campaign_parents ecp on ecp.parent_id = ft.campaign_id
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
  if (p_decision_type in ('subcampaign_of', 'same_question_as') and p_action = 'approve')
     or (p_decision_type = 'subcampaign_of' and p_action = 'clear') then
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

create or replace view sciscape_catalog_v1.publications with (security_barrier = true) as
select p.id,
       k.public_key,
       p.metadata ->> 'title' as title,
       p.metadata ->> 'abstract' as abstract,
       coalesce(p.metadata -> 'categories', '[]'::jsonb) as categories,
       coalesce(p.metadata -> 'keywords', '[]'::jsonb) as keywords,
       coalesce(p.metadata -> 'display', '[]'::jsonb) as display,
       p.accepted_at,
       coalesce((select jsonb_agg(distinct jsonb_build_object('type', c.account_type, 'id', c.account_id))
                   from sciscape_private.admission_claims ac
                   join sciscape_private.account_claims c on c.id = ac.claim_id
                  where ac.publication_id = p.id), '[]'::jsonb) as admission_accounts,
       coalesce((select jsonb_agg(distinct jsonb_build_object('type', c.account_type, 'id', c.account_id))
                   from sciscape_private.current_account_claims c
                  where c.key_x = p.key_x), '[]'::jsonb) as current_accounts,
       (select max(c.checked_at) from sciscape_private.account_claims c where c.key_x = p.key_x) as association_checked_at,
       exists (select 1 from sciscape_private.revocations r where r.key_x = p.key_x) as revoked,
       coalesce((select jsonb_agg(l.descriptor order by l.descriptor)
                   from sciscape_private.permitted_locations l
                  where l.publication_id = p.id), '[]'::jsonb) as descriptors,
       coalesce((select jsonb_agg(jsonb_build_object('descriptor', l.descriptor, 'status', l.status,
                                                     'checked_at', l.last_checked_at) order by l.descriptor)
                   from sciscape_private.permitted_locations l
                  where l.publication_id = p.id), '[]'::jsonb) as source_status,
       p.search_text,
       cc.citing_publications,
       cc.citing_publications_24h,
       cc.citing_publications_48h,
       cc.citing_publications_7d,
       coalesce((select jsonb_agg(jsonb_build_object('account', jsonb_build_object('type', n.account_type, 'id', n.account_id),
                                                     'name', n.record ->> 'name') order by n.account_type, n.account_id)
                   from (select distinct on (c.account_type, c.account_id)
                                c.account_type, c.account_id, convert_from(c.claim, 'UTF8')::jsonb as record
                           from sciscape_private.account_claims c
                          where c.key_x = p.key_x
                            and c.invalidated_at is null
                            and not exists (select 1 from sciscape_private.revocations r where r.key_x = c.key_x)
                            and (c.expires_at > now()
                                 or exists (select 1 from sciscape_private.admission_claims ac
                                             where ac.publication_id = p.id and ac.claim_id = c.id))
                          order by c.account_type, c.account_id, (c.expires_at > now()) desc, c.checked_at desc, c.id desc) n
                  where n.record ->> 'name' is not null), '[]'::jsonb) as publisher_names,
       (select min(t.gen_time) from sciscape_private.timestamp_proofs t
         where t.signature_sha256 = sha256(p.signature)) as proven_at,
       coalesce(vc.upvotes, 0) as upvotes,
       coalesce(vc.downvotes, 0) as downvotes,
       coalesce(vc.vote_score, 0) as vote_score,
       (select count(distinct c.source_id)
          from sciscape_private.citations c
          join sciscape_private.visible_catalog v on v.id = c.source_id
          join sciscape_private.publications src on src.id = v.id
         where c.target_key = 'sci:sha256:' || p.id
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb)
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb)
       ) as citing_papers,
       (exists (
         select 1 from sciscape_private.effective_campaign_parents ecp
         where ecp.child_id = p.id
       ) or exists (
         select 1 from sciscape_private.campaign_equivalents ce
         where ce.alias_id = p.id
       )) as has_campaign_parent,
       greatest(p.accepted_at, (select max(v.accepted_at)
          from sciscape_private.citations c
          join sciscape_private.visible_catalog v on v.id = c.source_id
          join sciscape_private.publications src on src.id = v.id
         where c.target_key = 'sci:sha256:' || p.id
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb)
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb)
       )) as campaign_activity_at
  from sciscape_private.publications p
  join sciscape_private.visible_catalog v on v.id = p.id
  join sciscape_private.signing_keys k on k.x = p.key_x
  left join sciscape_private.vote_counts vc on vc.publication_id = p.id
  cross join lateral (
    select count(distinct c.source_id) as citing_publications,
           count(distinct c.source_id) filter (where s.accepted_at >= now() - interval '24 hours') as citing_publications_24h,
           count(distinct c.source_id) filter (where s.accepted_at >= now() - interval '48 hours') as citing_publications_48h,
           count(distinct c.source_id) filter (where s.accepted_at >= now() - interval '7 days') as citing_publications_7d
      from sciscape_private.citations c
      join sciscape_private.visible_catalog s on s.id = c.source_id
     where c.target_key = 'sci:sha256:' || p.id
  ) cc;


create or replace function sciscape_private.cache_versions()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'moderation_event_id', coalesce((select max(b.id) from sciscape_private.block_events b), 0),
    'latest_admission_at', (select max(p.accepted_at) from sciscape_private.publications p),
    'latest_revocation_at', (select max(r.verified_at) from sciscape_private.revocations r),
    'latest_claim_check_at', (select max(c.checked_at) from sciscape_private.account_claims c),
    'vote_event_count', (select count(*) from sciscape_private.vote_events),
    'vote_claim_count', (select count(*) from sciscape_private.vote_claims),
    'latest_claim_invalidation_at', (select max(c.invalidated_at) from sciscape_private.account_claims c),
    'latest_timestamp_proof_id', coalesce((select max(t.id) from sciscape_private.timestamp_proofs t), 0),
    'latest_campaign_event_id', coalesce((select max(e.id) from sciscape_private.campaign_editorial_events e), 0),
    'latest_campaign_field_at', (select max(f.updated_at) from sciscape_private.campaign_fields f))
$$;


-- Unscoped catalog search: kept separate from scoped search so adding scope
-- conditions never alters the PostgreSQL query plan for ordinary searches.
create function sciscape_private.search_catalog_unscoped(p jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with args as (
    select nullif(left(p ->> 'q', 300), '') as q,
           -- Retired sort names are aliases, not separate ranking modes.
           case coalesce(p ->> 'sort', 'latest')
             when 'cited24h' then 'cited'
             when 'cited48h' then 'cited'
             when 'cited7d' then 'cited'
             when 'upvoted' then 'rated'
             else coalesce(p ->> 'sort', 'latest') end as sort,
           (p ->> 'since')::timestamptz as since,
           coalesce((p ->> 'asOf')::timestamptz, now()) as as_of,
           p ->> 'prefix' as prefix,
           p ->> 'scheme' as scheme,
           p ->> 'code' as code,
           p ->> 'key' as key_x,
           -- Older workers send a domain ID on its own.
           coalesce(p ->> 'account', 'domain:' || (p ->> 'domain')) as account,
           lower(left(p ->> 'publisher', 80)) as publisher,
           array(select jsonb_array_elements_text(coalesce(p -> 'tags', '[]'))) as tags,
           (p #>> '{after,accepted_at}')::timestamptz as after_date,
           p #>> '{after,id}' as after_id,
           coalesce((p #>> '{after,count}')::bigint, 0) as after_count
  ), query as (
    select args.*, websearch_to_tsquery('simple', q) as exact_query,
           websearch_to_tsquery('english', q) as stemmed_query
    from args
  ), eligible as not materialized (
    select pub.id, pub.accepted_at, pub.search_text, pub.metadata
    from sciscape_private.publications pub
    join sciscape_private.visible_catalog visible on visible.id = pub.id
    cross join query a
    where pub.accepted_at <= a.as_of and (a.since is null or pub.accepted_at >= a.since)
      and (a.prefix is null or starts_with(pub.id, a.prefix))
      and (a.key_x is null or pub.key_x = a.key_x)
      and (a.scheme is null or coalesce(pub.metadata -> 'categories', '[]'::jsonb)
        @> jsonb_build_array(jsonb_build_object('scheme', a.scheme, 'code', a.code)))
      and (cardinality(a.tags) = 0 or sciscape_private.keyword_tags(pub.metadata -> 'keywords') @> a.tags)
      and (a.account is null or exists (
        select 1 from sciscape_private.admission_claims ac
        join sciscape_private.account_claims c on c.id = ac.claim_id
        where ac.publication_id = pub.id
          and strpos(a.account, ':') > 1
          and c.account_type = split_part(a.account, ':', 1)
          and c.account_id = substr(a.account, strpos(a.account, ':') + 1)))
      and (a.publisher is null or exists (
        select 1 from sciscape_catalog_v1.publications display
        where display.id = pub.id and (
          exists (select 1 from jsonb_array_elements(display.publisher_names) n
                  where strpos(lower(n ->> 'name'), a.publisher) > 0)
          or exists (select 1 from jsonb_array_elements(display.admission_accounts || display.current_accounts) c
                  where c ->> 'type' = 'domain' and strpos(c ->> 'id', a.publisher) > 0)
        )))
  ), matches as (
    -- Normalize each text rank to [0, 1), then scale to a safe integer cursor.
    -- Scores depend only on this paper and query, never on other visible papers.
    select e.id, e.accepted_at,
      round(1000000000::numeric * (
        ts_rank(e.search_text, a.exact_query, 32)::numeric +
        ts_rank(sciscape_private.catalog_stemmed_text(e.metadata), a.stemmed_query, 32)::numeric
      ))::bigint as relevance
    from eligible e cross join query a
    where a.q is not null and (e.search_text @@ a.exact_query
       or sciscape_private.catalog_stemmed_text(e.metadata) @@ a.stemmed_query)
  ), candidates as (
    select m.* from matches m cross join query a where a.q is not null
    union all
    select e.id, e.accepted_at, 0::bigint from eligible e cross join query a
    where a.q is null and a.sort <> 'latest'
    union all
    select n.id, n.accepted_at, 0::bigint from query a
    cross join lateral (
      select e.id, e.accepted_at from eligible e
      where a.after_date is null or (e.accepted_at, e.id) < (a.after_date, a.after_id)
      order by e.accepted_at desc, e.id desc limit 21
    ) n
    where a.q is null and a.sort = 'latest'
  ), ranked as (
    select m.*, case a.sort
      when 'relevance' then m.relevance
      when 'rated' then coalesce(v.vote_score, 0)
      else coalesce(c.n, 0)
    end as sort_value
    from candidates m cross join query a
    left join sciscape_private.vote_counts v on a.sort = 'rated' and v.publication_id = m.id
    left join lateral (
      select count(distinct c.source_id) as n from sciscape_private.citations c
      join sciscape_private.visible_catalog v on v.id = c.source_id
      where a.sort = 'cited'
        and c.target_key = 'sci:sha256:' || m.id
        and v.accepted_at <= a.as_of
    ) c on true
  ), page as materialized (
    select r.* from ranked r cross join query a
    where a.after_date is null or (r.sort_value, r.accepted_at, r.id) < (a.after_count, a.after_date, a.after_id)
    order by r.sort_value desc, r.accepted_at desc, r.id desc
    limit 21
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('id', d.id, 'public_key', d.public_key, 'title', d.title, 'abstract', d.abstract,
      'categories', d.categories, 'keywords', d.keywords, 'display', d.display, 'accepted_at', d.accepted_at,
      'proven_at', d.proven_at, 'admission_accounts', d.admission_accounts, 'current_accounts', d.current_accounts,
      'publisher_names', d.publisher_names, 'revoked', d.revoked, 'descriptors', d.descriptors,
      'citing_publications', d.citing_publications, 'upvotes', d.upvotes, 'downvotes', d.downvotes,
      'sort_value', page.sort_value)
    order by page.sort_value desc, page.accepted_at desc, page.id desc), '[]'::jsonb)
  from page
  cross join lateral (
    select * from sciscape_catalog_v1.publications d where d.id = page.id offset 0
  ) d
$$;

-- Scoped search over a scientific field slug or a campaign digest.
-- Resolves the effective campaign graph first, enforces the charter cap, then
-- uses indexed citation and category lookups before composing catalog filters.
create function sciscape_private.search_catalog_scoped(p jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_scope text := lower(btrim(coalesce(p ->> 'campaign', '')));
  v_contributions_only boolean := coalesce((p ->> 'contributions_only')::boolean, false);
  v_max_charters integer := greatest(1, coalesce((sciscape_private.setting('campaign_scope') ->> 'max_charters')::integer, 500));
  v_is_field boolean := false;
  v_canonical_id text;
  v_charter_ids text[] := '{}'::text[];
  v_target_keys text[] := '{}'::text[];
  v_subject_keys text[] := '{}'::text[];
  v_result jsonb;
begin
  select exists (select 1 from sciscape_private.campaign_fields f where f.slug = v_scope) into v_is_field;

  if v_is_field then
    if not v_contributions_only then
      select coalesce(array_agg(distinct s.scheme || ':' || s.code_pattern order by s.scheme || ':' || s.code_pattern), '{}'::text[])
        into v_subject_keys
        from sciscape_private.campaign_field_subjects s
       where s.field_slug = v_scope;
    end if;

    -- Start from branches explicitly approved for this field, walk every
    -- descendant in the effective graph once, and include editor-linked equivalents.
    with recursive
    approved_roots as (
      select distinct cc.canonical_id as id
        from sciscape_private.active_campaign_decisions d
        join sciscape_private.campaign_canonical cc on cc.id = d.subject_id
       where d.decision_type = 'field_placement'
         and d.action = 'approve'
         and d.target_id = v_scope
    ),
    walk(id) as (
      select r.id from approved_roots r
      union
      select ecp.child_id
        from walk w
        join sciscape_private.effective_campaign_parents ecp on ecp.parent_id = w.id
    ),
    expanded as (
      select w.id from walk w
      union
      select eq.alias_id
        from walk w
        join sciscape_private.campaign_equivalents eq on eq.canonical_id = w.id
    )
    select coalesce(array_agg(id order by id), '{}'::text[])
      into v_charter_ids
      from expanded;

  elsif v_scope ~ '^[0-9a-f]{64}$' then
    select cc.canonical_id into v_canonical_id
      from sciscape_private.campaign_canonical cc
     where cc.id = v_scope;

    if v_canonical_id is null then
      raise exception using errcode = 'P0002', message = 'unknown campaign scope';
    end if;

    with recursive
    walk(id) as (
      select (v_canonical_id collate "C") as id
      union
      select ecp.child_id
        from walk w
        join sciscape_private.effective_campaign_parents ecp on ecp.parent_id = w.id
    ),
    expanded as (
      select w.id from walk w
      union
      select eq.alias_id
        from walk w
        join sciscape_private.campaign_equivalents eq on eq.canonical_id = w.id
    )
    select coalesce(array_agg(id order by id), '{}'::text[])
      into v_charter_ids
      from expanded;
  else
    raise exception using errcode = 'P0002', message = 'unknown campaign scope';
  end if;

  if coalesce(cardinality(v_charter_ids), 0) > v_max_charters then
    raise exception using errcode = '54000', message = 'campaign scope exceeds maximum reachable charters';
  end if;

  if coalesce(cardinality(v_charter_ids), 0) = 0 and coalesce(cardinality(v_subject_keys), 0) = 0 then
    return '[]'::jsonb;
  end if;

  select coalesce(array_agg('sci:sha256:' || id order by id), '{}'::text[])
    into v_target_keys
    from unnest(v_charter_ids) as id;

  with args as (
    select nullif(left(p ->> 'q', 300), '') as q,
           case coalesce(p ->> 'sort', 'latest')
             when 'cited24h' then 'cited'
             when 'cited48h' then 'cited'
             when 'cited7d' then 'cited'
             when 'upvoted' then 'rated'
             else coalesce(p ->> 'sort', 'latest') end as sort,
           (p ->> 'since')::timestamptz as since,
           coalesce((p ->> 'asOf')::timestamptz, now()) as as_of,
           p ->> 'prefix' as prefix,
           p ->> 'scheme' as scheme,
           p ->> 'code' as code,
           p ->> 'key' as key_x,
           coalesce(p ->> 'account', 'domain:' || (p ->> 'domain')) as account,
           lower(left(p ->> 'publisher', 80)) as publisher,
           array(select jsonb_array_elements_text(coalesce(p -> 'tags', '[]'))) as tags,
           (p #>> '{after,accepted_at}')::timestamptz as after_date,
           p #>> '{after,id}' as after_id,
           coalesce((p #>> '{after,count}')::bigint, 0) as after_count
  ), query as (
    select args.*, websearch_to_tsquery('simple', q) as exact_query,
           websearch_to_tsquery('english', q) as stemmed_query
    from args
  ), campaign_hits as materialized (
    select c.source_id as id,
           array_agg(distinct substr(c.target_key, 12) order by substr(c.target_key, 12)) as cited_ids
      from sciscape_private.citations c
     where cardinality(v_target_keys) > 0
       and c.target_key = any(v_target_keys)
     group by c.source_id
  ), subject_hits as materialized (
    select pub.id
      from sciscape_private.publications pub
     where cardinality(v_subject_keys) > 0
       and pub.accepted_at is not null
       and not sciscape_private.is_campaign_categories(pub.metadata -> 'categories')
       and sciscape_private.category_match_keys(pub.metadata -> 'categories') && v_subject_keys
  ), scoped_membership as materialized (
    select coalesce(ch.id, sh.id) as id,
           coalesce(ch.cited_ids, '{}'::text[]) as cited_ids,
           (sh.id is not null) as subject_matched
      from campaign_hits ch
      full outer join subject_hits sh on sh.id = ch.id
  ), eligible as not materialized (
    select pub.id, pub.accepted_at, pub.search_text, pub.metadata,
           sm.cited_ids, sm.subject_matched
      from scoped_membership sm
      join sciscape_private.publications pub on pub.id = sm.id
      join sciscape_private.visible_catalog visible on visible.id = pub.id
      cross join query a
     where not sciscape_private.is_campaign_categories(pub.metadata -> 'categories')
       and pub.accepted_at <= a.as_of and (a.since is null or pub.accepted_at >= a.since)
       and (a.prefix is null or starts_with(pub.id, a.prefix))
       and (a.key_x is null or pub.key_x = a.key_x)
       and (a.scheme is null or coalesce(pub.metadata -> 'categories', '[]'::jsonb)
         @> jsonb_build_array(jsonb_build_object('scheme', a.scheme, 'code', a.code)))
       and (cardinality(a.tags) = 0 or sciscape_private.keyword_tags(pub.metadata -> 'keywords') @> a.tags)
       and (a.account is null or exists (
         select 1 from sciscape_private.admission_claims ac
         join sciscape_private.account_claims c on c.id = ac.claim_id
         where ac.publication_id = pub.id
           and strpos(a.account, ':') > 1
           and c.account_type = split_part(a.account, ':', 1)
           and c.account_id = substr(a.account, strpos(a.account, ':') + 1)))
       and (a.publisher is null or exists (
         select 1 from sciscape_catalog_v1.publications display
         where display.id = pub.id and (
           exists (select 1 from jsonb_array_elements(display.publisher_names) n
                   where strpos(lower(n ->> 'name'), a.publisher) > 0)
           or exists (select 1 from jsonb_array_elements(display.admission_accounts || display.current_accounts) c
                   where c ->> 'type' = 'domain' and strpos(c ->> 'id', a.publisher) > 0)
         )))
  ), matches as (
    select e.id, e.accepted_at, e.cited_ids, e.subject_matched,
      round(1000000000::numeric * (
        ts_rank(e.search_text, a.exact_query, 32)::numeric +
        ts_rank(sciscape_private.catalog_stemmed_text(e.metadata), a.stemmed_query, 32)::numeric
      ))::bigint as relevance
    from eligible e cross join query a
    where a.q is not null and (e.search_text @@ a.exact_query
       or sciscape_private.catalog_stemmed_text(e.metadata) @@ a.stemmed_query)
  ), candidates as (
    select m.* from matches m cross join query a where a.q is not null
    union all
    select e.id, e.accepted_at, e.cited_ids, e.subject_matched, 0::bigint from eligible e cross join query a
    where a.q is null
  ), ranked as (
    select m.*, case a.sort
      when 'relevance' then m.relevance
      when 'rated' then coalesce(v.vote_score, 0)
      when 'cited' then coalesce(c.n, 0)
      else 0::bigint
    end as sort_value
    from candidates m cross join query a
    left join sciscape_private.vote_counts v on a.sort = 'rated' and v.publication_id = m.id
    left join lateral (
      select count(distinct c.source_id) as n from sciscape_private.citations c
      join sciscape_private.visible_catalog v on v.id = c.source_id
      where a.sort = 'cited'
        and c.target_key = 'sci:sha256:' || m.id
        and v.accepted_at <= a.as_of
    ) c on true
  ), page as materialized (
    select r.* from ranked r cross join query a
    where a.after_date is null or (r.sort_value, r.accepted_at, r.id) < (a.after_count, a.after_date, a.after_id)
    order by r.sort_value desc, r.accepted_at desc, r.id desc
    limit 21
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('id', d.id, 'public_key', d.public_key, 'title', d.title, 'abstract', d.abstract,
      'categories', d.categories, 'keywords', d.keywords, 'display', d.display, 'accepted_at', d.accepted_at,
      'proven_at', d.proven_at, 'admission_accounts', d.admission_accounts, 'current_accounts', d.current_accounts,
      'publisher_names', d.publisher_names, 'revoked', d.revoked, 'descriptors', d.descriptors,
      'citing_publications', d.citing_publications, 'upvotes', d.upvotes, 'downvotes', d.downvotes,
      'sort_value', page.sort_value,
      'match_reasons', jsonb_build_object(
        'subjects', case when page.subject_matched then coalesce((
          select jsonb_agg(jsonb_build_object('scheme', cat ->> 'scheme', 'code', cat ->> 'code')
                           order by cat ->> 'scheme', cat ->> 'code')
            from jsonb_array_elements(coalesce(d.categories, '[]'::jsonb)) cat
           where sciscape_private.category_match_keys(jsonb_build_array(cat)) && v_subject_keys
        ), '[]'::jsonb) else '[]'::jsonb end,
        'campaigns', case when cardinality(page.cited_ids) > 0 then coalesce((
          select jsonb_agg(jsonb_build_object(
                   'cited_id', cid,
                   'canonical_id', coalesce(cc.canonical_id, cid),
                   'title', cp.metadata ->> 'title'
                 ) order by cid)
            from unnest(page.cited_ids) as cid
            join sciscape_private.publications cp on cp.id = cid
            left join sciscape_private.campaign_canonical cc on cc.id = cid
        ), '[]'::jsonb) else '[]'::jsonb end
      ))
    order by page.sort_value desc, page.accepted_at desc, page.id desc), '[]'::jsonb)
    into v_result
  from page
  cross join lateral (
    select * from sciscape_catalog_v1.publications d where d.id = page.id offset 0
  ) d;

  return v_result;
end
$$;

-- Pick a page before fetching display metadata, within one database request.
create or replace function sciscape_worker_v1.search_catalog(p jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if nullif(btrim(p ->> 'campaign'), '') is not null then
    return sciscape_private.search_catalog_scoped(p);
  end if;
  return sciscape_private.search_catalog_unscoped(p);
end
$$;

drop function sciscape_worker_v1.campaign_catalog(text, integer, text[], timestamptz, text);

create function sciscape_worker_v1.campaign_catalog(
  p_kind text,
  p_limit integer,
  p_targets text[] default '{}',
  p_before_at timestamptz default null,
  p_before_id text default null,
  p_field text default null
)
returns setof jsonb
language sql stable security definer set search_path = ''
as $$
  with target_ids as materialized (
    select distinct substr(t, 12) as id
      from unnest(coalesce(p_targets[1:24], '{}'::text[])) t
     where t like 'sci:sha256:%'
  ),
  -- Papers and workflows on a canonical campaign include direct citations to
  -- its editor-linked equivalents while preserving which digest was cited.
  expanded_targets as materialized (
    select id as target_id, id as requested_id from target_ids
    union
    select eq.alias_id as target_id, t.id as requested_id
      from target_ids t
      join sciscape_private.campaign_equivalents eq on eq.canonical_id = t.id
     where p_kind in ('papers', 'workflows')
  ),
  paper_matches as materialized (
    select c.source_id,
           array_agg(distinct 'sci:sha256:' || et.requested_id order by 'sci:sha256:' || et.requested_id) as targets,
           array_agg(distinct substr(c.target_key, 12) order by substr(c.target_key, 12)) as cited_targets
      from sciscape_private.citations c
      join expanded_targets et on c.target_key = 'sci:sha256:' || et.target_id
     where p_kind in ('papers', 'workflows')
     group by c.source_id
  ),
  branch_matches as materialized (
    select ecp.child_id as source_id,
           array_agg(distinct 'sci:sha256:' || ecp.parent_id order by 'sci:sha256:' || ecp.parent_id) as targets
      from sciscape_private.effective_campaign_parents ecp
      join target_ids t on t.id = ecp.parent_id
     where p_kind = 'branches'
     group by ecp.child_id
  ),
  candidates as materialized (
    -- Roots (optionally scoped to a field) and featured canonical campaigns.
    select cc.id, null::text[] as targets, null::text[] as cited_targets
      from sciscape_private.campaign_canonical cc
     where p_kind in ('roots', 'featured')
       and cc.is_canonical
       and (p_before_at is null or (cc.accepted_at, cc.id) < (p_before_at, p_before_id))
       and (p_field is null or exists (
         select 1 from sciscape_private.effective_campaign_fields ecf
          where ecf.campaign_id = cc.id and ecf.field_slug = p_field
       ))
       and (p_kind <> 'roots' or (
         case
           when p_field is null then not exists (
             select 1 from sciscape_private.effective_campaign_parents ecp
              where ecp.child_id = cc.id
           )
           else not exists (
             select 1 from sciscape_private.effective_campaign_parents ecp
             join sciscape_private.effective_campaign_fields pf
               on pf.campaign_id = ecp.parent_id and pf.field_slug = p_field
              where ecp.child_id = cc.id
           )
         end
       ))
    union all
    select p.id, bm.targets, null::text[] as cited_targets
      from branch_matches bm
      join sciscape_private.publications p on p.id = bm.source_id
     where p.accepted_at is not null
       and (p_before_at is null or (p.accepted_at, p.id) < (p_before_at, p_before_id))
    union all
    select p.id, pm.targets, pm.cited_targets
      from paper_matches pm
      join sciscape_private.publications p on p.id = pm.source_id
     where p.accepted_at is not null
       and (p_before_at is null or (p.accepted_at, p.id) < (p_before_at, p_before_id))
       and not sciscape_private.is_campaign_categories(p.metadata -> 'categories')
       and (p_kind <> 'papers' or not sciscape_private.is_workflow_categories(p.metadata -> 'categories'))
       and (p_kind <> 'workflows' or sciscape_private.is_workflow_categories(p.metadata -> 'categories'))
  ),
  ranked as materialized (
    select v.id, v.activity_at, c.targets, c.cited_targets, v.vote_score
      from candidates c
      cross join lateral (
        select p.id, p.vote_score,
               case when p_kind = 'branches' then p.campaign_activity_at else p.accepted_at end as activity_at
          from sciscape_catalog_v1.publications p
         where p.id = c.id
           and (p_kind = 'papers' or not p.revoked)
           and (p_kind <> 'featured' or p.citing_papers >= 10)
         limit 1
      ) v
  ),
  single_list as (
    select id, activity_at, targets, cited_targets from ranked where p_kind <> 'branches'
     order by case when p_kind = 'workflows' then vote_score else 0 end desc, activity_at desc, id desc
     limit greatest(0, least(p_limit, 51))
  ),
  branch_edges as (
    select r.id, r.activity_at, t.target,
           row_number() over (partition by t.target order by r.activity_at desc, r.id desc) as position
      from ranked r cross join lateral unnest(r.targets) t(target)
     where p_kind = 'branches'
  ),
  selected as materialized (
    select id, activity_at, targets, cited_targets from single_list
    union all
    select id, activity_at, array_agg(target order by target), null::text[] as cited_targets
      from branch_edges
     where position <= greatest(0, least(p_limit, case when cardinality(p_targets) = 1 then 51 else 13 end))
     group by id, activity_at
  )
  select to_jsonb(p)
         || case when r.targets is null then '{}'::jsonb else jsonb_build_object('targets', r.targets) end
         || case when r.cited_targets is null then '{}'::jsonb else jsonb_build_object('cited_targets', r.cited_targets) end
    from selected r
    cross join lateral (select * from sciscape_catalog_v1.publications p where p.id = r.id limit 1) p
   order by case when p_kind = 'workflows' then p.vote_score else 0 end desc, r.activity_at desc, r.id desc
$$;

-- Discovery endpoint data: list configured scientific fields, their subject
-- mappings, and current campaign and paper counts.
create function sciscape_worker_v1.campaign_fields()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with recursive
  approved_roots as (
    select distinct d.target_id as field_slug, cc.canonical_id as id
      from sciscape_private.active_campaign_decisions d
      join sciscape_private.campaign_canonical cc on cc.id = d.subject_id
     where d.decision_type = 'field_placement'
       and d.action = 'approve'
  ),
  field_branch_walk(field_slug, id) as (
    select r.field_slug, r.id from approved_roots r
    union
    select w.field_slug, ecp.child_id
      from field_branch_walk w
      join sciscape_private.effective_campaign_parents ecp on ecp.parent_id = w.id
  ),
  field_charters as (
    select field_slug, id from field_branch_walk
    union
    select w.field_slug, eq.alias_id
      from field_branch_walk w
      join sciscape_private.campaign_equivalents eq on eq.canonical_id = w.id
  ),
  field_campaign_papers as (
    select distinct fc.field_slug, c.source_id as paper_id
      from field_charters fc
      join sciscape_private.citations c on c.target_key = 'sci:sha256:' || fc.id
      join sciscape_private.visible_catalog v on v.id = c.source_id
      join sciscape_private.publications p on p.id = v.id
     where not sciscape_private.is_campaign_categories(p.metadata -> 'categories')
  ),
  field_subject_keys as (
    select s.field_slug, array_agg(distinct s.scheme || ':' || s.code_pattern) as keys
      from sciscape_private.campaign_field_subjects s
     group by s.field_slug
  ),
  field_subject_papers as (
    select distinct fsk.field_slug, p.id as paper_id
      from field_subject_keys fsk
      join sciscape_private.publications p
        on sciscape_private.category_match_keys(p.metadata -> 'categories') && fsk.keys
      join sciscape_private.visible_catalog v on v.id = p.id
     where not sciscape_private.is_campaign_categories(p.metadata -> 'categories')
  ),
  field_papers as (
    select field_slug, count(distinct paper_id) as paper_count
      from (
        select field_slug, paper_id from field_campaign_papers
        union
        select field_slug, paper_id from field_subject_papers
      ) u
     group by field_slug
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'slug', f.slug,
      'name', f.name,
      'description', f.description,
      'display_order', f.display_order,
      'subjects', coalesce((
        select jsonb_agg(jsonb_build_object('scheme', s.scheme, 'code_pattern', s.code_pattern)
                         order by s.scheme, s.code_pattern)
          from sciscape_private.campaign_field_subjects s
         where s.field_slug = f.slug
      ), '[]'::jsonb),
      'campaign_count', (
        select count(distinct ecf.campaign_id)
          from sciscape_private.effective_campaign_fields ecf
         where ecf.field_slug = f.slug
      ),
      'approved_campaign_count', (
        select count(distinct ecf.campaign_id)
          from sciscape_private.effective_campaign_fields ecf
         where ecf.field_slug = f.slug and ecf.search_approved
      ),
      'paper_count', coalesce(fp.paper_count, 0)
    ) order by f.display_order, f.slug
  ), '[]'::jsonb)
  from sciscape_private.campaign_fields f
  left join field_papers fp on fp.field_slug = f.slug
$$;

-- Discovery and page metadata for a single campaign digest: canonical ID,
-- equivalents, supersession, fields, effective parents, and paginated children.
create function sciscape_worker_v1.campaign_info(
  p_id text,
  p_limit integer default 20,
  p_before_at timestamptz default null,
  p_before_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row sciscape_private.campaign_canonical%rowtype;
  v_canon_title text;
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 50));
  v_equivalents jsonb;
  v_superseded_by jsonb;
  v_supersedes jsonb;
  v_fields jsonb;
  v_parents jsonb;
  v_children jsonb;
  v_has_more boolean := false;
  v_equiv_record jsonb;
  v_citing_papers bigint;
begin
  if p_id is null or p_id !~ '^[0-9a-f]{64}$' then
    return null;
  end if;

  select * into v_row from sciscape_private.campaign_canonical cc where cc.id = p_id;
  if not found then
    return null;
  end if;

  select p.metadata ->> 'title' into v_canon_title
    from sciscape_private.publications p
   where p.id = v_row.canonical_id;

  if not v_row.is_canonical then
    select jsonb_build_object(
             'canonical_id', eq.canonical_id,
             'canonical_title', v_canon_title,
             'reason', eq.reason,
             'editor', eq.editor,
             'created_at', eq.created_at
           )
      into v_equiv_record
      from sciscape_private.campaign_equivalents eq
     where eq.alias_id = p_id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', eq.alias_id,
           'title', p.metadata ->> 'title',
           'reason', eq.reason,
           'editor', eq.editor,
           'created_at', eq.created_at
         ) order by eq.alias_id), '[]'::jsonb)
    into v_equivalents
    from sciscape_private.campaign_equivalents eq
    join sciscape_private.publications p on p.id = eq.alias_id
   where eq.canonical_id = v_row.canonical_id;

  select jsonb_build_object(
           'id', s.replacement_id,
           'title', p.metadata ->> 'title',
           'reason', s.reason,
           'editor', s.editor,
           'created_at', s.created_at
         )
    into v_superseded_by
    from sciscape_private.campaign_supersessions s
    join sciscape_private.publications p on p.id = s.replacement_id
   where s.older_id = p_id
   limit 1;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.older_id,
           'title', p.metadata ->> 'title',
           'reason', s.reason,
           'editor', s.editor,
           'created_at', s.created_at
         ) order by s.older_id), '[]'::jsonb)
    into v_supersedes
    from sciscape_private.campaign_supersessions s
    join sciscape_private.publications p on p.id = s.older_id
   where s.replacement_id = v_row.canonical_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'slug', f.slug,
           'name', f.name,
           'source', ecf.source,
           'search_approved', ecf.search_approved
         ) order by f.display_order, f.slug), '[]'::jsonb)
    into v_fields
    from sciscape_private.effective_campaign_fields ecf
    join sciscape_private.campaign_fields f on f.slug = ecf.field_slug
   where ecf.campaign_id = v_row.canonical_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', ecp.parent_id,
           'title', p.metadata ->> 'title',
           'source', ecp.source
         ) order by ecp.parent_id), '[]'::jsonb)
    into v_parents
    from sciscape_private.effective_campaign_parents ecp
    join sciscape_private.publications p on p.id = ecp.parent_id
   where ecp.child_id = v_row.canonical_id;

  with child_rows as (
    select p.id, p.title, p.abstract, p.citing_papers, p.campaign_activity_at, p.accepted_at, ecp.source
      from sciscape_private.effective_campaign_parents ecp
      join sciscape_catalog_v1.publications p on p.id = ecp.child_id
     where ecp.parent_id = v_row.canonical_id
       and not p.revoked
       and (p_before_at is null or (p.campaign_activity_at, p.id) < (p_before_at, p_before_id))
     order by p.campaign_activity_at desc, p.id desc
     limit v_limit + 1
  ),
  trimmed as (
    select * from child_rows
     order by campaign_activity_at desc, id desc
     limit v_limit
  )
  select coalesce((select jsonb_agg(jsonb_build_object(
           'id', t.id,
           'title', t.title,
           'abstract', t.abstract,
           'citing_papers', t.citing_papers,
           'campaign_activity_at', t.campaign_activity_at,
           'accepted_at', t.accepted_at,
           'source', t.source
         ) order by t.campaign_activity_at desc, t.id desc) from trimmed t), '[]'::jsonb),
         (select count(*) > v_limit from child_rows)
    into v_children, v_has_more;

  -- Distinct public papers citing the canonical digest or any of its equivalents.
  select count(distinct c.source_id)
    into v_citing_papers
    from sciscape_private.citations c
    join sciscape_private.visible_catalog v on v.id = c.source_id
    join sciscape_private.publications src on src.id = v.id
   where c.target_key in (
           select 'sci:sha256:' || id
             from (
               select (v_row.canonical_id collate "C") as id
               union
               select eq.alias_id from sciscape_private.campaign_equivalents eq
                where eq.canonical_id = v_row.canonical_id
             ) group_ids
         )
     and not sciscape_private.is_campaign_categories(src.metadata -> 'categories')
     and not sciscape_private.is_workflow_categories(src.metadata -> 'categories');

  return jsonb_build_object(
    'id', v_row.id,
    'title', v_row.metadata ->> 'title',
    'abstract', v_row.metadata ->> 'abstract',
    'canonical_id', v_row.canonical_id,
    'canonical_title', v_canon_title,
    'is_canonical', v_row.is_canonical,
    'same_question_as', v_equiv_record,
    'equivalents', v_equivalents,
    'superseded_by', v_superseded_by,
    'supersedes', v_supersedes,
    'fields', v_fields,
    'parents', v_parents,
    'children', v_children,
    'has_more_children', v_has_more,
    'canonical_citing_papers', v_citing_papers
  );
end
$$;

-- Targeted revokes and grants for objects added by this migration (matching 90_access_grants.sql).
revoke all on table
  sciscape_private.campaign_fields,
  sciscape_private.campaign_field_subjects,
  sciscape_private.campaign_editorial_events,
  sciscape_private.active_campaign_decisions,
  sciscape_private.visible_campaigns,
  sciscape_private.campaign_equivalents,
  sciscape_private.campaign_supersessions,
  sciscape_private.campaign_canonical,
  sciscape_private.effective_campaign_parents,
  sciscape_private.effective_campaign_fields
from public, anon, authenticated, service_role;

revoke all on sequence
  sciscape_private.campaign_editorial_events_id_seq
from public, anon, authenticated, service_role;

revoke all on function
  sciscape_private.is_campaign_categories(jsonb),
  sciscape_private.is_workflow_categories(jsonb),
  sciscape_private.category_match_keys(jsonb),
  sciscape_private.campaign_editorial_events_append_only(),
  sciscape_private.set_campaign_decision(text, text, text, text, text, text),
  sciscape_private.upsert_campaign_field(text, text, text, integer),
  sciscape_private.set_campaign_field_subject(text, text, text, boolean),
  sciscape_private.search_catalog_unscoped(jsonb),
  sciscape_private.search_catalog_scoped(jsonb)
from public, anon, authenticated, service_role;

revoke all on function
  sciscape_worker_v1.campaign_catalog(text, integer, text[], timestamptz, text, text),
  sciscape_worker_v1.campaign_fields(),
  sciscape_worker_v1.campaign_info(text, integer, timestamptz, text)
from public, anon, authenticated, service_role;

grant execute on function
  sciscape_worker_v1.campaign_catalog(text, integer, text[], timestamptz, text, text),
  sciscape_worker_v1.campaign_fields(),
  sciscape_worker_v1.campaign_info(text, integer, timestamptz, text)
to anon, authenticated, service_role;

grant execute on function
  sciscape_private.set_campaign_decision(text, text, text, text, text, text),
  sciscape_private.upsert_campaign_field(text, text, text, integer),
  sciscape_private.set_campaign_field_subject(text, text, text, boolean)
to sciscape_operator;

grant select on table
  sciscape_private.campaign_fields,
  sciscape_private.campaign_field_subjects,
  sciscape_private.campaign_editorial_events,
  sciscape_private.active_campaign_decisions,
  sciscape_private.visible_campaigns,
  sciscape_private.campaign_equivalents,
  sciscape_private.campaign_supersessions,
  sciscape_private.campaign_canonical,
  sciscape_private.effective_campaign_parents,
  sciscape_private.effective_campaign_fields
to sciscape_operator;

alter table sciscape_private.campaign_fields enable row level security;
create policy operator_read on sciscape_private.campaign_fields for select to sciscape_operator using (true);

alter table sciscape_private.campaign_field_subjects enable row level security;
create policy operator_read on sciscape_private.campaign_field_subjects for select to sciscape_operator using (true);

alter table sciscape_private.campaign_editorial_events enable row level security;
create policy operator_read on sciscape_private.campaign_editorial_events for select to sciscape_operator using (true);
