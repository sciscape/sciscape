-- AlphaXiv copies attested by the SCI signer and checked against the public PDF.
create table sciscape_private.alphaxiv_publications (
  publication_id text collate "C" primary key references sciscape_private.publications (id),
  paper_id text collate "C" not null unique,
  pdf_sha256 text not null check (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  constraint alphaxiv_paper_id_format check (paper_id ~ '^[0-9]{4}[.][A-Za-z0-9][A-Za-z0-9._-]{0,149}v[1-9][0-9]{0,5}$')
);

create or replace function sciscape_private.publication_page_state(p_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v sciscape_private.publication_visibility%rowtype;
  v_alphaxiv_id text;
begin
  if p_id is null or p_id !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'invalid publication id';
  end if;
  if sciscape_private.publication_id_blocked(p_id) then
    return jsonb_build_object('id', p_id, 'state', 'blocked');
  end if;
  select * into v from sciscape_private.publication_visibility pv where pv.id = p_id;
  if not found then
    return jsonb_build_object('id', p_id, 'state', 'unknown');
  elsif v.blocked_by is not null then
    return jsonb_build_object('id', p_id, 'state', 'blocked');
  elsif v.accepted_at is not null then
    select a.paper_id into v_alphaxiv_id
      from sciscape_private.alphaxiv_publications a where a.publication_id = p_id;
    return jsonb_build_object('id', p_id, 'state', 'catalog', 'accepted_at', v.accepted_at)
      || case when v_alphaxiv_id is null then '{}'::jsonb
              else jsonb_build_object('alphaxiv_id', v_alphaxiv_id) end;
  end if;
  return jsonb_build_object('id', p_id, 'state', 'lookup_only');
end
$$;

-- A null paper ID checks ownership and reads the current link before any download.
create function sciscape_private.alphaxiv_link(p_id text, p_key_x text, p_paper_id text, p_pdf_sha256 text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  link sciscape_private.alphaxiv_publications;
begin
  if not exists (
    select 1 from sciscape_private.publications p
    where p.id = p_id and p.key_x = p_key_x and p.accepted_at is not null
      and not exists (select 1 from sciscape_private.revocations r where r.key_x = p.key_x)
  ) or sciscape_private.publication_page_state(p_id)->>'state' <> 'catalog' then
    return null;
  end if;
  if p_paper_id is not null then
    insert into sciscape_private.alphaxiv_publications (publication_id, paper_id, pdf_sha256)
    values (p_id, p_paper_id, p_pdf_sha256)
    on conflict do nothing;
  end if;
  select * into link from sciscape_private.alphaxiv_publications a where a.publication_id = p_id;
  return jsonb_build_object('paper_id', link.paper_id, 'pdf_sha256', link.pdf_sha256);
end
$$;

revoke all on function sciscape_private.alphaxiv_link(text, text, text, text) from public, anon, authenticated;
grant execute on function sciscape_private.alphaxiv_link(text, text, text, text) to service_role;

revoke all privileges on sciscape_private.alphaxiv_publications from public, anon, authenticated, service_role;

grant select, insert, update, delete on sciscape_private.alphaxiv_publications to sciscape_operator;
alter table sciscape_private.alphaxiv_publications enable row level security;
create policy operator_manage on sciscape_private.alphaxiv_publications to sciscape_operator using (true) with check (true);

-- Existing TESS paper. The public v1 PDF matches the saved Sciscape render byte for byte.
insert into sciscape_private.alphaxiv_publications (publication_id, paper_id, pdf_sha256)
select id, '2611.sci-a5131355b961v1', '6c2ec7ce9f34bcd0cd5ff44d71c216bff0d110eb25fbe4953ae8fe8745906432' from sciscape_private.publications
where id = 'a5131355b9615ad61701e5d9153c945a9c7131afa9f7fc74727e0c5924dba0c6' and accepted_at is not null;
