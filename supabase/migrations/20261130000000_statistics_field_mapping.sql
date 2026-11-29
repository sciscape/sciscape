-- The exact stat.ML mapping takes precedence over this Mathematics fallback.
insert into sciscape_private.campaign_field_subjects (field_slug, scheme, code_pattern)
values ('mathematics', 'arxiv', 'stat.*')
on conflict (field_slug, scheme, code_pattern) do nothing;
