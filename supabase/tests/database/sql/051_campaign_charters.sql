-- The homepage reads existing public catalog facts. Repeat citations from a
-- single paper and moderated publications cannot advance the campaign to ten.
do $$
declare
  marker jsonb := '[{"scheme":"sciscape","code":"campaign"}]';
  campaign t.pub := t.admit('campaign', 'campaign-owner', jsonb_build_object('categories', marker));
  target text := 'sci:sha256:' || campaign.id;
  paper t.pub;
  featured boolean;
  discovered jsonb;
  quiet_campaign t.pub;
  quiet_subcampaign t.pub;
  quiet_target text;
begin
  perform t.backdate(campaign.id, '2020-01-01'::timestamptz);
  perform t.assert(exists (
    select 1 from sciscape_catalog_v1.publications
    where categories @> marker and not revoked and not has_campaign_parent and citing_publications = 0
  ), 'new campaign is discoverable before it has been cited');

  perform t.admit('subquestion', 'campaign-owner', jsonb_build_object('categories', marker,
    'citations', jsonb_build_array(jsonb_build_object('target', target))), p_target_keys => array[target]);
  perform t.admit('legacy-subquestion', 'legacy-owner', jsonb_build_object('categories',
    '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb,
    'citations', jsonb_build_array(jsonb_build_object('target', target))), p_target_keys => array[target]);
  perform t.assert(exists (
    select 1 from sciscape_catalog_v1.publications where id = campaign.id and citing_publications = 2 and citing_papers = 0
      and campaign_activity_at = accepted_at
  ), 'child campaigns do not count as papers or update the activity date');

  perform t.eq((select count(*) from sciscape_catalog_v1.publications where has_campaign_parent), 2::bigint,
    'both category spellings appear under their campaign parent');

  select jsonb_agg(entry) into discovered
  from sciscape_worker_v1.campaign_catalog('branches', 49, array[target]) as entry;
  perform t.eq(jsonb_array_length(discovered), 1, 'cross-signer citations require editorial placement');
  perform sciscape_private.curate_campaign('parent', (
    select id from sciscape_catalog_v1.publications where title = 'Title legacy-subquestion'
  ), campaign.id, 'add', 'Test approved cross-publisher placement');
  select jsonb_agg(entry) into discovered
  from sciscape_worker_v1.campaign_catalog('branches', 49, array[target]) as entry;
  perform t.eq(jsonb_array_length(discovered), 2, 'both category spellings work in the curated graph');
  perform t.assert(not exists (
    select 1 from jsonb_array_elements(discovered) entry where entry -> 'targets' <> to_jsonb(array[target])
  ), 'subcampaign records retain the matched parent citation');

  quiet_campaign := t.admit('quiet-campaign', 'quiet-owner', jsonb_build_object('categories', marker));
  quiet_target := 'sci:sha256:' || quiet_campaign.id;
  quiet_subcampaign := t.admit('quiet-subcampaign', 'quiet-owner', jsonb_build_object('categories', marker,
    'citations', jsonb_build_array(jsonb_build_object('target', quiet_target))), p_target_keys => array[quiet_target]);
  perform t.backdate(quiet_subcampaign.id, '2020-01-01'::timestamptz);
  select jsonb_agg(entry) into discovered
  from sciscape_worker_v1.campaign_catalog('branches', 1, array[target, quiet_target]) as entry;
  perform t.eq(jsonb_array_length(discovered), 2, 'branch limit applies separately to each parent');
  perform t.assert(exists (
    select 1 from jsonb_array_elements(discovered) entry where entry ->> 'id' = quiet_subcampaign.id
  ), 'the busiest root does not crowd out a quieter root');

  for i in 1..10 loop
    paper := t.admit('paper-' || i, 'publisher-' || i,
      jsonb_build_object('citations', jsonb_build_array(
        jsonb_build_object('target', target), jsonb_build_object('target', target, 'relations', jsonb_build_array('reviews')))),
      p_target_keys => array[target, target]);
    perform t.backdate(paper.id, '2020-01-01'::timestamptz + i * interval '1 day');
    select exists (
      select 1 from sciscape_catalog_v1.publications
      where categories @> marker and not revoked and citing_papers >= 10
    ) into featured;
    perform t.eq(featured, i = 10, 'homepage threshold at paper ' || i);
  end loop;
  perform t.eq(
    (select campaign_activity_at from sciscape_catalog_v1.publications where id = campaign.id),
    '2020-01-11'::timestamptz, 'newest direct paper determines recent activity');
  perform sciscape_private.block('publication', paper.id, 'test', 'op');
  perform t.eq((select count(*) from sciscape_worker_v1.campaign_catalog('papers', 51, array[target])), 9::bigint,
    'the paper feed deduplicates repeated citations and excludes the hidden paper');
  perform t.assert(exists (
    select 1 from sciscape_catalog_v1.publications where id = campaign.id and citing_papers = 9 and campaign_activity_at = '2020-01-10'::timestamptz
  ), 'a hidden citing paper drops from the count');
end $$;
