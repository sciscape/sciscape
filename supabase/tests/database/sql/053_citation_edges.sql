-- The catalog's citation columns read derived citation_edges. After every kind
-- of change to the visibility rule's inputs they must equal the original
-- per-citation definitions, and selecting, filtering or ordering by them must
-- stay cheap on a catalog of realistic size.

-- The definitions the view used before citation_edges, evaluated directly.
create function t.reference_citation_columns()
returns table (id text, citing_publications bigint, citing_publications_7d bigint, citing_papers bigint,
               has_campaign_parent boolean, campaign_activity_at timestamptz)
language sql stable as $$
  select p.id,
         (select count(distinct c.source_id) from sciscape_private.citations c
            join sciscape_private.visible_catalog s on s.id = c.source_id
           where c.target_key = 'sci:sha256:' || p.id),
         (select count(distinct c.source_id) from sciscape_private.citations c
            join sciscape_private.visible_catalog s on s.id = c.source_id
           where c.target_key = 'sci:sha256:' || p.id and s.accepted_at >= now() - interval '7 days'),
         (select count(distinct c.source_id) from sciscape_private.citations c
            join sciscape_private.visible_catalog v on v.id = c.source_id
            join sciscape_private.publications src on src.id = v.id
           where c.target_key = 'sci:sha256:' || p.id
             and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb)
             and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
             and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb)),
         exists (select 1 from sciscape_private.citations c
                   join sciscape_private.visible_catalog parent on parent.id = substr(c.target_key, 12)
                   join sciscape_private.publications pub on pub.id = parent.id
                  where c.source_id = p.id and c.target_key like 'sci:sha256:%'
                    and not exists (select 1 from sciscape_private.revocations r where r.key_x = parent.key_x)
                    and (pub.metadata -> 'categories' @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
                      or pub.metadata -> 'categories' @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)),
         greatest(p.accepted_at, (select max(v.accepted_at) from sciscape_private.citations c
            join sciscape_private.visible_catalog v on v.id = c.source_id
            join sciscape_private.publications src on src.id = v.id
           where c.target_key = 'sci:sha256:' || p.id
             and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb)
             and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
             and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb)))
    from sciscape_private.publications p
    join sciscape_private.visible_catalog v on v.id = p.id
$$;

create function t.check_citation_columns(p_step text, p_reference boolean default true) returns void language plpgsql as $$
declare
  v_diff bigint;
  v_edges bigint;
begin
  if p_reference then
    select count(*) into v_diff from (
      (select id, citing_publications, citing_publications_7d, citing_papers, has_campaign_parent, campaign_activity_at
         from sciscape_catalog_v1.publications
       except select * from t.reference_citation_columns())
      union all
      (select * from t.reference_citation_columns()
       except select id, citing_publications, citing_publications_7d, citing_papers, has_campaign_parent, campaign_activity_at
         from sciscape_catalog_v1.publications)) d;
    perform t.eq(v_diff, 0::bigint, p_step || ': view citation columns equal the per-citation definitions');
  end if;
  -- The incrementally maintained table equals a full rebuild.
  create temp table edges_before on commit drop as select * from sciscape_private.citation_edges;
  perform sciscape_private.refresh_citation_edges(null);
  select count(*) into v_edges from (
    (select * from edges_before except select * from sciscape_private.citation_edges)
    union all
    (select * from sciscape_private.citation_edges except select * from edges_before)) d;
  drop table edges_before;
  perform t.eq(v_edges, 0::bigint, p_step || ': incremental edges equal a full rebuild');
  perform t.eq((select count(*) from sciscape_private.visible_publications),
               (select count(*) from sciscape_private.publication_visibility where blocked_by is null),
               p_step || ': visible_publications matches publication_visibility');
end $$;

do $$
declare
  campaign_marker jsonb := '[{"scheme":"sciscape","code":"campaign"}]';
  workflow_marker jsonb := '[{"scheme":"sciscape","code":"workflow"}]';
  root t.pub := t.admit('edges-root', 'edges-owner', jsonb_build_object('categories', campaign_marker));
  root_key text := 'sci:sha256:' || root.id;
  sub t.pub;
  flow t.pub;
  paper t.pub;
  spammer t.pub;
  late t.pub;
  early t.pub;
  early_edge_tid tid;
  sub_key text;
begin
  perform t.check_citation_columns('new campaign');

  sub := t.admit('edges-sub', 'edges-sub-owner', jsonb_build_object('categories', campaign_marker,
    'citations', jsonb_build_array(jsonb_build_object('target', root_key))), p_target_keys => array[root_key]);
  sub_key := 'sci:sha256:' || sub.id;
  flow := t.admit('edges-flow', 'edges-flow-owner', jsonb_build_object('categories', workflow_marker,
    'citations', jsonb_build_array(jsonb_build_object('target', root_key))), p_target_keys => array[root_key]);
  paper := t.admit('edges-paper', 'edges-paper-owner', jsonb_build_object(
    'citations', jsonb_build_array(jsonb_build_object('target', root_key), jsonb_build_object('target', root_key),
                                   jsonb_build_object('target', sub_key))),
    p_target_keys => array[root_key, root_key, sub_key]);
  spammer := t.admit('edges-spam', 'edges-spam-owner', jsonb_build_object(
    'citations', jsonb_build_array(jsonb_build_object('target', root_key))), p_target_keys => array[root_key],
    p_domain => 'lab.spam.example');
  perform t.check_citation_columns('admissions');
  perform t.assert(exists (select 1 from sciscape_catalog_v1.publications
    where id = root.id and citing_publications = 4 and citing_papers = 2 and not has_campaign_parent),
    'subcampaigns and workflows count as citations but not papers');
  perform t.assert((select has_campaign_parent from sciscape_catalog_v1.publications where id = sub.id),
    'subcampaign has its parent');

  perform t.backdate(paper.id, now() - interval '30 days');
  perform t.backdate(spammer.id, now() - interval '20 days');
  perform t.backdate(root.id, now() - interval '60 days');
  perform t.check_citation_columns('backdated admissions');
  perform t.eq((select campaign_activity_at from sciscape_catalog_v1.publications where id = root.id),
    now() - interval '20 days', 'the newest citing paper sets campaign activity');

  -- Publication, key, account, and domain blocks, and clearing them.
  perform sciscape_private.block('publication', spammer.id, 'test', 'op');
  perform t.check_citation_columns('publication block');
  perform t.eq((select campaign_activity_at from sciscape_catalog_v1.publications where id = root.id),
    now() - interval '30 days', 'a hidden paper no longer advances campaign activity');
  perform sciscape_private.clear_block('publication', spammer.id, 'test', 'op');
  perform t.check_citation_columns('cleared publication block');
  perform sciscape_private.block('key', paper.key_x, 'test', 'op');
  perform t.check_citation_columns('key block');
  perform sciscape_private.clear_block('key', paper.key_x, 'test', 'op');
  perform sciscape_private.block('domain_pattern', '*.spam.example', 'test', 'op');
  perform t.check_citation_columns('domain pattern block');
  perform sciscape_private.clear_block('domain_pattern', '*.spam.example', 'test', 'op');
  perform sciscape_private.block('account', 'domain:blocked.example', 'test', 'op');
  perform t.check_citation_columns('account block without claims');
  -- A retained claim for a blocked account hides its key's publications. The
  -- submission path refuses such claims, so write the row directly.
  insert into sciscape_private.account_claims (key_x, account_type, account_id, claim, signature, expires_at)
  values (paper.key_x, 'domain', 'blocked.example', t.claim('edges-paper-owner', 'domain', 'blocked.example'),
          t.sig('blocked-claim'), now() + interval '30 days');
  perform t.check_citation_columns('claim for a blocked account');
  perform t.assert(not exists (select 1 from sciscape_catalog_v1.publications where id = paper.id),
    'the claim hides the paper');
  perform t.eq((select citing_papers from sciscape_catalog_v1.publications where id = root.id), 1::bigint,
    'the hidden paper leaves the count');
  update sciscape_private.account_claims set account_id = 'unblocked.example'
   where account_id = 'blocked.example';
  perform t.check_citation_columns('claim moved off the blocked account');
  delete from sciscape_private.account_claims where account_id = 'unblocked.example';
  perform t.check_citation_columns('claim deleted');

  -- A revoked parent key ends the parent link, not the citation counts.
  perform sciscape_private.record_revocation(t.revocation('edges-owner'), t.sig('edges-rev'));
  perform t.check_citation_columns('parent key revoked');
  perform t.assert(not (select has_campaign_parent from sciscape_catalog_v1.publications where id = sub.id),
    'a revoked parent is no longer a campaign parent');

  -- Citations recorded before their target is admitted.
  late := t.make_pub('edges-late', 'edges-late-owner', jsonb_build_object('categories', campaign_marker));
  early := t.admit('edges-early-citer', 'edges-early-owner', jsonb_build_object(
    'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || late.id))),
    p_target_keys => array['sci:sha256:' || late.id]);
  select ctid into strict early_edge_tid from sciscape_private.citation_edges
   where target_id = late.id and source_id = early.id;
  perform t.assert(not (select has_campaign_parent from sciscape_catalog_v1.publications where id = early.id),
    'unadmitted target is indexed but is not a public campaign parent');
  perform t.admit('edges-late', 'edges-late-owner', jsonb_build_object('categories', campaign_marker));
  perform t.eq((select ctid from sciscape_private.citation_edges where target_id = late.id and source_id = early.id),
    early_edge_tid, 'admitting a target does not rewrite existing incoming edges');
  perform t.assert((select has_campaign_parent from sciscape_catalog_v1.publications where id = early.id),
    'target admission activates direct campaign parent without edge rebuild');
  perform t.check_citation_columns('target admitted after its citer');

  -- Derived metadata rewrites change categories.
  update sciscape_private.publications set metadata = jsonb_set(metadata, '{categories}', workflow_marker)
   where id = paper.id;
  perform t.check_citation_columns('metadata rewrite');
  perform t.check_citation_columns('final');
end $$;

-- Regression: these selections timed out at production size (about 22,000
-- entries) because every filtered or sorted scan computed the selected derived
-- fields for every entry. At that size each must now finish inside one second.
insert into sciscape_private.publications (id, key_x, policy_version, accepted_at, manifest, signature, sci_json, metadata)
select lpad(to_hex(i), 64, '0'), (select key_x from sciscape_private.publications limit 1), 'bench',
       now() - i * interval '10 minutes', '\x01'::bytea, t.sig('bench-' || i), '\x7b7d'::bytea,
       jsonb_build_object('title', 'Paper ' || i, 'abstract', repeat('Measured results. ', 40),
         'categories', case when i % 200 = 0 then '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
                            else '[{"scheme":"arxiv","code":"cs.LG"}]'::jsonb end)
  from generate_series(1, 20000) i;
insert into sciscape_private.citations (source_id, position, target, target_key)
select lpad(to_hex(i), 64, '0'), j, 'sci:sha256:' || lpad(to_hex((i * 17 + j * 7919) % 20000 + 1), 64, '0'),
       'sci:sha256:' || lpad(to_hex((i * 17 + j * 7919) % 20000 + 1), 64, '0')
  from generate_series(1, 20000) i cross join generate_series(0, 7) j;
-- Like production, every entry has a source location and an admission claim.
insert into sciscape_private.locations (publication_id, descriptor, verified_at, policy_version, last_checked_at)
select p.id, 'https://archive.example/.well-known/sci/archive.json', now(), 'bench', now()
  from sciscape_private.publications p where p.policy_version = 'bench';
insert into sciscape_private.admission_claims (publication_id, claim_id)
select p.id, c.id
  from sciscape_private.publications p join sciscape_private.account_claims c on c.key_x = p.key_x
 where p.policy_version = 'bench';
analyze;

do $$
declare
  campaigns text := $q$categories @> '[{"scheme":"sciscape","code":"campaign"}]'$q$;
  queries text[] := array[
    'select id, campaign_activity_at from sciscape_catalog_v1.publications where ' || campaigns || ' limit 3',
    'select id, citing_papers from sciscape_catalog_v1.publications where ' || campaigns || ' limit 3',
    'select id from sciscape_catalog_v1.publications where ' || campaigns || ' order by campaign_activity_at desc nulls last limit 3',
    'select id, title, abstract, accepted_at, has_campaign_parent, citing_publications_7d, vote_score, revoked from sciscape_catalog_v1.publications where ' || campaigns || ' limit 50',
    'select * from sciscape_catalog_v1.publications where ' || campaigns || ' order by citing_papers desc limit 50',
    'select * from sciscape_catalog_v1.publications order by accepted_at desc, id desc limit 20',
    'select id from sciscape_catalog_v1.publications order by campaign_activity_at desc nulls last, id desc limit 20',
    'select id from sciscape_catalog_v1.publications order by citing_papers desc, id desc limit 20',
    'select id from sciscape_catalog_v1.publications order by citing_publications_7d desc, id desc limit 20',
    'select id from sciscape_catalog_v1.publications order by has_campaign_parent desc, id desc limit 20',
    -- Wide pages: every column, keyset order, non-leakproof filters.
    'select * from sciscape_catalog_v1.publications where accepted_at < now() - interval ''7 days'' order by accepted_at desc, id desc limit 20',
    'select * from sciscape_catalog_v1.publications where search_text @@ to_tsquery(''simple'', ''paper'') order by accepted_at desc, id desc limit 20',
    'select * from sciscape_catalog_v1.publications where ' || campaigns || ' limit 50',
    'select * from sciscape_catalog_v1.publications order by citing_publications desc, accepted_at desc, id desc limit 20'];
  query text;
  started timestamptz;
  elapsed interval;
  plan_line text;
begin
  -- Bulk statements refresh correctly (the reference definitions are too slow to run here).
  perform t.check_citation_columns('bulk catalog', p_reference => false);
  set local role anon;
  foreach query in array queries loop
    started := clock_timestamp();
    -- Serialize whole rows, as PostgREST does, so no selected column is skipped.
    execute 'select length(string_agg(to_jsonb(q)::text, '','')) from (' || query || ') q';
    elapsed := clock_timestamp() - started;
    if elapsed >= interval '1 second' then
      for plan_line in execute 'explain (analyze, buffers) select length(string_agg(to_jsonb(q)::text, '','')) from (' || query || ') q' loop
        raise notice '%', plan_line;
      end loop;
    end if;
    perform t.assert(elapsed < interval '1 second', format('%s took %s', query, elapsed));
  end loop;
  reset role;
end $$;
