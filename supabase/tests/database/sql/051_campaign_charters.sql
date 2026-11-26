-- The homepage reads existing public catalog facts. Repeat citations from a
-- single paper and moderated publications cannot advance the charter to ten.
do $$
declare
  marker jsonb := '[{"scheme":"sci-campaign","code":"charter"}]';
  charter t.pub := t.admit('charter', 'charter-owner', jsonb_build_object('categories', marker));
  target text := 'sci:sha256:' || charter.id;
  paper t.pub;
  featured boolean;
begin
  perform t.assert(exists (
    select 1 from sciscape_catalog_v1.publications
    where categories @> marker and not revoked and citing_publications = 0
  ), 'new charter is discoverable before it has been cited');

  for i in 1..10 loop
    paper := t.admit('paper-' || i, 'publisher-' || i,
      jsonb_build_object('citations', jsonb_build_array(
        jsonb_build_object('target', target), jsonb_build_object('target', target, 'relations', jsonb_build_array('reviews')))),
      p_target_keys => array[target, target]);
    select exists (
      select 1 from sciscape_catalog_v1.publications
      where categories @> marker and not revoked and citing_publications >= 10
    ) into featured;
    perform t.eq(featured, i = 10, 'homepage threshold at paper ' || i);
  end loop;
  perform sciscape_private.block('publication', paper.id, 'test', 'op');
  perform t.assert(exists (
    select 1 from sciscape_catalog_v1.publications where id = charter.id and citing_publications = 9
  ), 'a hidden citing paper drops from the count');
end $$;
