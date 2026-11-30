insert into sciscape_private.campaign_fields (slug, name, description, display_order)
values ('history', 'History', 'Historical studies and research using primary sources.', 110)
on conflict (slug) do nothing;

insert into sciscape_private.campaign_field_subjects (field_slug, scheme, code_pattern)
values ('history', 'anzsrc-for-2020', '4303*')
on conflict do nothing;
