-- =============================================================================================================================
-- Publishing from the workspaces (2026-11). Run it in the Supabase SQL Editor BEFORE deploying the marketplace API that publishes.
-- Safe to run twice. It adds, and changes nothing already published:
--   * author_owners: which person publishes under an author name (their id at accounts_service). Never public.
--   * template_submissions: what a person sent, waiting for a moderator, approved, rejected (with the reason) or withdrawn.
--   * the status "withdrawn" for a Template taken out of the catalogue (by its author or a moderator).
--   * a private storage bucket, template-submissions, where the workspaces send the files (the API takes no large body).
-- =============================================================================================================================

-- Who publishes under an author name. The names the catalogue had before (Agentivity Labs) have no owner until Ops gives them.
create table if not exists public.author_owners (
  author_id   text primary key references public.authors (id) on delete cascade,
  person_id   text unique not null,
  assigned_at timestamptz not null default now()
);

-- Never read with the public key: no policy, only the service role (the API) reads and writes it.
alter table public.author_owners enable row level security;

-- A Template taken out of the catalogue keeps its row (its id stays its author's), with this status.
do $$
declare
  name text;
begin
  select conname into name from pg_constraint
  where conrelid = 'public.templates'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%status%';
  if name is not null then
    execute format('alter table public.templates drop constraint %I', name);
  end if;
end $$;
alter table public.templates add constraint templates_status_check check (status in ('draft', 'pending', 'published', 'rejected', 'withdrawn'));

-- What a person sent. Its id is the one of the upload (the file waits at template-submissions/<person_id>/<id>.template.json).
create table if not exists public.template_submissions (
  id            text primary key,
  slug          text not null,
  version       text not null,
  author_id     text not null references public.authors (id),
  person_id     text not null,
  email         text not null,
  workspace     text,
  status        text not null check (status in ('pending', 'approved', 'rejected', 'withdrawn')),
  reason        text,
  file_path     text not null,
  summary       jsonb not null,
  warnings      jsonb not null default '[]',
  submitted_at  timestamptz not null default now(),
  reviewed_at   timestamptz,
  reviewed_by   text
);

create index if not exists template_submissions_status_idx on public.template_submissions (status, submitted_at);
create index if not exists template_submissions_slug_idx   on public.template_submissions (slug);
create index if not exists template_submissions_person_idx on public.template_submissions (person_id);

-- Only the service role: an email and a workspace are in there.
alter table public.template_submissions enable row level security;

-- The files sent, private: read by the API (to check and publish them) and by the moderators through it.
insert into storage.buckets (id, name, public)
values ('template-submissions', 'template-submissions', false)
on conflict (id) do update set public = false;
