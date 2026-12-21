-- Apply after the Open TSA trust chain is deployed to the functions and reader.
-- Retry jobs affected by the outage, including jobs admitted earlier whose
-- last attempt failed during the outage. Leave custom endpoints and leases alone.
with switched as (
  update sciscape_private.settings
     set value = value || '{
       "url": "https://tsr.open-tsa.eu/",
       "ca_certificate_url": "https://open-tsa.eu/certs/tsa-root.crt",
       "rate_limit_bucket": "tsa:tsr.open-tsa.eu"
     }'::jsonb,
         updated_at = now()
   where key = 'timestamp_authority'
     and value ->> 'url' = 'https://freetsa.org/tsr'
  returning key
)
update sciscape_private.jobs j
   set state = 'pending', attempts = 0, next_attempt_at = now(),
       last_error = null, completed_at = null, updated_at = now()
 where exists (select 1 from switched)
   and j.kind = 'timestamp'
   and j.state in ('pending', 'dead')
   and j.updated_at >= '2026-12-06 23:39:00+00'::timestamptz
   and (j.last_error like 'TSA %' or j.last_error = 'lease expired');
