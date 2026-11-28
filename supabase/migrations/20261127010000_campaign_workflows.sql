-- Community workflows are signed publications, discovered through direct campaign citations.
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
       exists (
         select 1 from sciscape_private.citations c
         join sciscape_private.visible_catalog parent on parent.id = substr(c.target_key, 12)
         join sciscape_private.publications pub on pub.id = parent.id
         where c.source_id = p.id and c.target_key like 'sci:sha256:%'
           and not exists (select 1 from sciscape_private.revocations r where r.key_x = parent.key_x)
           and (pub.metadata -> 'categories' @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
             or pub.metadata -> 'categories' @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
       ) as has_campaign_parent,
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

comment on view sciscape_catalog_v1.publications is
  'Public catalog entries: admitted, not blocked. Keyset order: accepted_at desc, id desc.';
comment on column sciscape_catalog_v1.publications.id is 'Publication digest (SCI protocol 8.1.1).';
comment on column sciscape_catalog_v1.publications.public_key is 'Signer public JWK from the verified manifest.';
comment on column sciscape_catalog_v1.publications.accepted_at is 'First catalog admission time.';
comment on column sciscape_catalog_v1.publications.proven_at is 'Earliest retained trusted RFC 3161 gen_time for this publication signature; null without a retained proof. Establishes existence by this time, not authorship or creation time.';
comment on column sciscape_catalog_v1.publications.admission_accounts is 'Distinct account objects verified at admission.';
comment on column sciscape_catalog_v1.publications.current_accounts is 'Distinct account objects currently verified (SCI protocol 6.6).';
comment on column sciscape_catalog_v1.publications.publisher_names is 'Display names from the most recently checked current claim per key-account pair, else the lapsed claim this publication was admitted under; not identity identifiers or proof of authorship.';
comment on column sciscape_catalog_v1.publications.revoked is 'Known verified key revocation. false means none known, not proof of none.';
comment on column sciscape_catalog_v1.publications.search_text is 'simple-config tsvector of title, keywords, abstract. Use plfts(simple).';
comment on column sciscape_catalog_v1.publications.citing_publications is 'Distinct public catalog publications citing this one.';

comment on column sciscape_catalog_v1.publications.citing_papers is 'Distinct public citing publications without campaign or workflow categories.';
comment on column sciscape_catalog_v1.publications.campaign_activity_at is 'Latest catalog admission time of this publication or a public non-campaign, non-workflow publication that directly cites it.';

create or replace function sciscape_worker_v1.campaign_catalog(
  p_kind text,
  p_limit integer,
  p_targets text[] default '{}',
  p_before_at timestamptz default null,
  p_before_id text default null
)
returns setof jsonb
language sql stable security definer set search_path = ''
as $$
  -- Deduplicate citation sources first, retaining all selected parent links.
  with matches as materialized (
    select c.source_id, array_agg(distinct c.target_key) as targets
    from sciscape_private.citations c
    where p_kind in ('branches', 'papers', 'workflows')
      and c.target_key like 'sci:sha256:%'
      and c.target_key = any(p_targets[1:24])
    group by c.source_id
  ),
  candidates as materialized (
    select p.id, null::text[] as targets
    from sciscape_private.publications p
    where p_kind in ('roots', 'featured')
      and p.accepted_at is not null
      and (p_before_at is null or (p.accepted_at, p.id) < (p_before_at, p_before_id))
      and (p.metadata -> 'categories' @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
        or p.metadata -> 'categories' @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
    union all
    select p.id, m.targets
    from matches m join sciscape_private.publications p on p.id = m.source_id
    where p.accepted_at is not null
      and (p_before_at is null or (p.accepted_at, p.id) < (p_before_at, p_before_id))
      and (p_kind <> 'papers' or not (coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb))
      and (p_kind <> 'workflows' or coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb)
      and (p_kind = 'branches') = (
        coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
        or coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb
      )
  ),
  -- Point lookups enforce catalog visibility and compute the requested ranking.
  ranked as materialized (
    select v.id, v.activity_at, c.targets, v.vote_score
    from candidates c
    cross join lateral (
      select p.id, p.vote_score, case when p_kind = 'branches' then p.campaign_activity_at else p.accepted_at end as activity_at
      from sciscape_catalog_v1.publications p
      where p.id = c.id
        and (p_kind = 'papers' or not p.revoked)
        and (p_kind <> 'roots' or not p.has_campaign_parent)
        and (p_kind <> 'featured' or p.citing_papers >= 10)
      limit 1
    ) v
  ),
  single_list as (
    select id, activity_at, targets from ranked where p_kind <> 'branches'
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
    select * from single_list
    union all
    select id, activity_at, array_agg(target order by target)
    from branch_edges
    -- Keep the directory's bounded preview independent for each parent.
    where position <= greatest(0, least(p_limit, case when cardinality(p_targets) = 1 then 51 else 13 end))
    group by id, activity_at
  )
  select to_jsonb(p) || case when r.targets is null then '{}'::jsonb else jsonb_build_object('targets', r.targets) end
  from selected r
  cross join lateral (select * from sciscape_catalog_v1.publications p where p.id = r.id limit 1) p
  order by case when p_kind = 'workflows' then p.vote_score else 0 end desc, r.activity_at desc, r.id desc
$$;

notify pgrst, 'reload schema';
