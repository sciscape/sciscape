-- Archive counts and page boundaries share the visible catalog snapshot.
do $$
declare
  paper t.pub;
  first_on_second_page text;
  last_on_second_page text;
  next_day t.pub := t.admit('archive-next-day', 'k-next-day');
  lookup_only t.pub := t.make_pub('archive-lookup-only', 'k-lookup-only');
  day_one date := '2026-11-09';
  day_two date := '2026-11-10';
begin
  -- Exactly midnight UTC belongs to the next date even when the source uses Pacific time.
  perform t.backdate(next_day.id, '2026-11-09T16:00:00-08:00');
  perform t.submit(lookup_only);
  for i in 1..102 loop
    paper := t.admit('archive-' || i, 'k-archive-' || i);
    perform t.backdate(paper.id, '2026-11-09T00:00:00Z'::timestamptz + i * interval '1 second');
    if i = 101 then first_on_second_page := paper.id; end if;
    if i = 102 then last_on_second_page := paper.id; end if;
  end loop;

  perform t.eq(sciscape_worker_v1.publication_archive_days(),
    '[{"day":"2026-11-10","count":1},{"day":"2026-11-09","count":102}]'::jsonb, 'archive dates are UTC and exclude lookup-only');
  perform t.eq(sciscape_worker_v1.publication_archive_page(day_one, 1) ->> 'pages', '2', 'archive page count');
  perform t.eq(jsonb_array_length(sciscape_worker_v1.publication_archive_page(day_one, 1) -> 'papers'), 100, 'archive page size');
  perform t.eq(sciscape_worker_v1.publication_archive_page(day_one, 2) #>> '{papers,0,id}', first_on_second_page, 'page two starts at paper 101');
  perform t.eq(sciscape_worker_v1.publication_archive_page(day_one, 2) #>> '{papers,1,id}', last_on_second_page, 'page two ends at paper 102');
  perform t.eq(sciscape_worker_v1.publication_archive_page(day_one, 3) -> 'papers', '[]'::jsonb, 'out-of-range page has no papers');
  perform t.eq(sciscape_worker_v1.publication_archive_page(day_two, 1) #>> '{papers,0,id}', next_day.id, 'next date includes UTC midnight');

  perform sciscape_private.block('publication', first_on_second_page, 'test', 'op');
  perform t.eq(sciscape_worker_v1.publication_archive_days() #>> '{1,count}', '101', 'archive counts exclude blocked papers');
  perform t.eq(sciscape_worker_v1.publication_archive_page(day_one, 2) #>> '{papers,0,id}', last_on_second_page, 'archive links exclude blocked papers');
end $$;
