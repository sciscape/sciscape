-- Synthetic, deterministic catalog; no production data or valid signatures.
-- :size publications, 200 publishers, five citations and one archive per paper.
select t.add_claim('bench-' || i, 'domain', 'lab-' || i || '.example')
from generate_series(0,199) i;

insert into sciscape_private.publications
  (id,key_x,policy_version,accepted_at,manifest,signature,sci_json,metadata)
select lpad(to_hex(i),64,'0'), t.key_x('bench-' || i % 200), 'benchmark',
       now() - i * interval '10 minutes', '\x01'::bytea, t.sig('paper-' || i), '\x7b7d'::bytea,
       jsonb_build_object(
         'title', case when i % 100 = 1 then 'Quantum optics and photon transport'
                       when i % 5 = 0 then 'Neural decoding and population dynamics'
                       else 'Measurement methods for complex systems' end || ' ' || i,
         'abstract', repeat('We study models and experimental measurements with reproducible data, uncertainty estimates, and comparisons across several conditions. ', 6),
         'keywords', jsonb_build_array('methods', 'measurement'),
         'categories', jsonb_build_array(jsonb_build_object('scheme','arxiv','code','cs.LG')))
from generate_series(1,:size) i;

insert into sciscape_private.admission_claims
select p.id,c.id from sciscape_private.publications p
join sciscape_private.account_claims c on c.key_x=p.key_x;

insert into sciscape_private.locations
  (publication_id,descriptor,verified_at,policy_version,last_checked_at)
select id,'https://archive.example/.well-known/sci/archive.json',now(),'benchmark',now()
from sciscape_private.publications;

insert into sciscape_private.citations(source_id,position,target,target_key)
select lpad(to_hex(i),64,'0'),j,
       'sci:sha256:' || lpad(to_hex((i * 17 + j * 7919) % :size + 1),64,'0'),
       'sci:sha256:' || lpad(to_hex((i * 17 + j * 7919) % :size + 1),64,'0')
from generate_series(1,:size) i cross join generate_series(0,4) j;

insert into sciscape_private.block_events(target_type,target_value,action,reason,operator)
select 'publication',lpad(to_hex(i),64,'0'),'block','synthetic fixture','benchmark'
from generate_series(97,:size,100) i;

vacuum analyze;
