-- Before a Worker starts reading the snapshot, make sure the feed is ready.
-- Share the scheduled refresh's lock and keep this work outside migration DDL.
begin;
set local transaction_timeout = '30s';
do $$
begin
  if not exists (select 1 from sciscape_private.visible_homepage_feed_snapshot) then
    perform pg_advisory_xact_lock(hashtextextended('sciscape:homepage_feed', 0));
    perform sciscape_private.refresh_homepage_feed();
  end if;
  if not exists (select 1 from sciscape_private.visible_homepage_feed_snapshot) then
    raise exception 'homepage feed is unavailable after warmup';
  end if;
end
$$;
commit;
