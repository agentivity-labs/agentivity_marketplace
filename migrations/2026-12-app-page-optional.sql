-- A VibeApp's own page is wished for, not required: without one, its sheet in the catalogue is its page.
-- Run once in the Supabase SQL Editor. The check stays: a page given is an https address.
alter table public.apps alter column page_url drop not null;
