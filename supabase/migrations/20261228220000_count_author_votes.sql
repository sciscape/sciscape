-- Let listed accounts vote on their own publications. Each account still adds at most one point.
create table sciscape_private.author_vote_accounts (
  account_type text collate "C" not null,
  account_id text collate "C" not null,
  added_at timestamptz not null default now(),
  primary key (account_type, account_id)
);
comment on table sciscape_private.author_vote_accounts is
  'Accounts exempt from the author self-vote exclusion. Listed publicly in the voting guide.';
revoke all on sciscape_private.author_vote_accounts from public, anon, authenticated, service_role;
grant select on sciscape_private.author_vote_accounts to sciscape_operator;
alter table sciscape_private.author_vote_accounts enable row level security;
create policy operator_read on sciscape_private.author_vote_accounts for select to sciscape_operator using (true);

-- Renewals do not multiply a key's opinion. Exclude author accounts by both type and ID,
-- except votes cast through an account listed in author_vote_accounts.
create or replace view sciscape_private.eligible_vote_accounts as
select distinct v.publication_id, v.id as vote_id, v.key_x, c.account_type, c.account_id, v.value
  from sciscape_private.visible_votes v
  join sciscape_private.vote_claims vc on vc.vote_id = v.id
  join sciscape_private.account_claims c on c.id = vc.claim_id
  join sciscape_private.publications p on p.id = v.publication_id
 where v.value <> 0 and not v.revoked and c.invalidated_at is null
   and (
     exists (
       select 1 from sciscape_private.author_vote_accounts a
        where a.account_type = c.account_type and a.account_id = c.account_id
     )
     or (v.key_x <> p.key_x and not exists (
       select 1 from sciscape_private.account_claims author
        where author.key_x = p.key_x and author.account_type = c.account_type and author.account_id = c.account_id
     ))
   );

insert into sciscape_private.author_vote_accounts (account_type, account_id)
values ('domain', 'clairebookworm.com'), ('domain', 'azaho.org');

select sciscape_private.refresh_vote_counts(null);
