do $$
declare
  paper t.pub := t.admit('alphaxiv-test', 'k-alphaxiv-test');
  link text := '2611.sci-studyv1';
begin
  perform t.assert(not (sciscape_worker_v1.publication_page_state(paper.id) ? 'alphaxiv_id'), 'unlinked publication');
  execute 'set local role sciscape_operator';
  insert into sciscape_private.alphaxiv_publications (publication_id, paper_id, pdf_sha256) values (paper.id, link, repeat('a', 64));
  execute 'reset role';
  perform t.eq(sciscape_worker_v1.publication_page_state(paper.id)->>'alphaxiv_id', link, 'catalog exposes verified link');
  perform t.assert(not has_table_privilege('anon', 'sciscape_private.alphaxiv_publications', 'INSERT'), 'public cannot write links');
  perform sciscape_private.block('publication', paper.id, 'test', 'op');
  perform t.assert(not (sciscape_worker_v1.publication_page_state(paper.id) ? 'alphaxiv_id'), 'blocked publication hides link');
end $$;
