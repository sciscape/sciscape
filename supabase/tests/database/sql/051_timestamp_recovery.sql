-- Exercise the data migration starting from the old authority and queue state.
update sciscape_private.settings
   set value = jsonb_set(value, '{url}', '"https://freetsa.org/tsr"')
 where key = 'timestamp_authority';

insert into sciscape_private.jobs (kind, work_key, state, attempts, max_attempts, next_attempt_at, last_error, created_at)
values
  ('timestamp', 'affected-pending', 'pending', 4, 20, now() + interval '6 hours', 'TSA HTTP 500', '2026-12-07'),
  ('timestamp', 'affected-dead', 'dead', 20, 20, now(), 'TSA HTTP 500', '2026-12-07'),
  ('timestamp', 'older-failure', 'dead', 20, 20, now(), 'TSA HTTP 500', '2026-12-01'),
  ('timestamp', 'unrelated-failure', 'dead', 1, 20, now(), 'malformed job input', '2026-12-07'),
  ('source_recheck', 'other-kind', 'dead', 1, 5, now(), 'TSA HTTP 500', '2026-12-07');

\ir ../../../migrations/20261209061000_restore_timestamp_acquisition.sql

select t.eq(sciscape_private.setting('timestamp_authority') ->> 'url', 'https://tsr.open-tsa.eu/', 'switch the old endpoint');
select t.eq(count(*), 2::bigint, 'retry pending and dead jobs affected by the outage')
  from sciscape_private.jobs
 where work_key like 'affected-%'
   and state = 'pending' and attempts = 0 and next_attempt_at <= now() and last_error is null;
select t.eq(count(*), 3::bigint, 'keep unrelated jobs dead')
  from sciscape_private.jobs where state = 'dead';

update sciscape_private.settings
   set value = jsonb_set(value, '{url}', '"https://custom.example/tsa"')
 where key = 'timestamp_authority';
update sciscape_private.jobs set last_error = 'TSA HTTP 500', attempts = 1 where work_key = 'affected-pending';

\ir ../../../migrations/20261209061000_restore_timestamp_acquisition.sql

select t.eq(sciscape_private.setting('timestamp_authority') ->> 'url', 'https://custom.example/tsa', 'keep a configured endpoint');
select t.eq(attempts, 1, 'leave the custom authority queue alone')
  from sciscape_private.jobs where work_key = 'affected-pending';
