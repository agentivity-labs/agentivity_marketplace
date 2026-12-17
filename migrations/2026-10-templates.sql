-- agentivity_marketplace — Templates (v2 of the catalogue)
-- Safe to run again: it brings public.templates to the final shape whatever state it is in (see the block below).
-- Run in the Supabase SQL Editor (Project -> SQL Editor -> New query), BEFORE deploying the new API and BEFORE publishing.
--
-- Order of the whole move:
--   1. this migration              (the old table is kept as public.templates_legacy, nothing is lost)
--   2. deploy agentivity_marketplace (the read-only API of the new shape)
--   3. node scripts/publish.mjs    (simulation), then  node scripts/publish.mjs --apply
--   4. later, once you are happy:  uncomment the last block of this file to drop public.templates_legacy
--
-- What changes: until now a row was ONE agent, team or workflow. A row is now ONE Template: a use case in a single file (the main
-- team/workflow, everything it calls, seed rows, cover). The format is described in
-- agentivity_service/.. /delivery/features/templates/template-format.md (section 2 for the fields, section 10 for the API).
--
-- Columns the API shows come from the file; the heavy ones (content, root_view) are never sent by the list endpoint.
-- `content` is the whole Template file WITHOUT cover.dataUri (the picture lives in the `template-covers` bucket, cover.imageUrl points to it).
-- `root_view` is what a card needs to draw the root graph: the root entity as { kind, name, entryJson } plus a `members` map.
-- The author is a row of public.authors (a Template points to it with author_id): one place for the name, the website, and later the
-- picture and the bio of whoever publishes. The reserved columns (visibility, status, rating, price) are unused by v1 (read-only
-- catalogue), present so uploads, moderation and monetisation do not need a breaking migration later.
-- There is no `labels` and no `department`: a Template is searched and filtered with its tags.

create extension if not exists pgcrypto;

-- Brings public.templates to the right shape, whatever its state today:
--   * the OLD table (one agent, team or workflow per row: department, kind, canvas_renderer...): renamed to templates_legacy, kept;
--   * a table of an EARLIER version of this migration (labels, an `author` column, ...): dropped and rebuilt below (it only holds what
--     the publishing script wrote, `./upload.sh --apply` writes it again);
--   * the table already in the final shape (author_id, no labels, no author, no department): left alone.
do $$
declare
  has_column boolean;
begin
  if not exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'templates') then
    return;
  end if;

  select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'templates' and column_name = 'root_kind') into has_column;

  if has_column then
    -- A Template-shaped table: is it the final one?
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'templates' and column_name in ('labels', 'author', 'department', 'canvas_renderer')
    ) or not exists (
      select 1 from information_schema.columns where table_schema = 'public' and table_name = 'templates' and column_name = 'author_id'
    ) then
      raise notice 'public.templates is from an earlier version of this migration: dropped, it is rebuilt below (publish again afterwards).';
      drop table public.templates cascade;
    else
      raise notice 'public.templates already has the final shape.';
    end if;
    return;
  end if;

  -- The old per-item table: out of the way (renamed, not dropped).
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'templates_legacy') then
    raise notice 'An older public.templates_legacy was there: dropped to make room for the current old table.';
    drop table public.templates_legacy;
  end if;
  alter table public.templates rename to templates_legacy;
  -- The old constraints keep their names after a rename and would collide with the new table's.
  if exists (select 1 from pg_constraint where conname = 'templates_pkey') then
    alter table public.templates_legacy rename constraint templates_pkey to templates_legacy_pkey;
  end if;
  if exists (select 1 from pg_constraint where conname = 'templates_slug_key') then
    alter table public.templates_legacy rename constraint templates_slug_key to templates_legacy_slug_key;
  end if;
  alter index if exists public.templates_kind_idx rename to templates_legacy_kind_idx;
  alter index if exists public.templates_department_idx rename to templates_legacy_department_idx;
  alter index if exists public.templates_status_idx rename to templates_legacy_status_idx;
end
$$;

-- Who publishes. The id is a slug (the file's author.id, or the name written as a slug); the publishing script keeps name and url up to date
-- from the Templates it publishes, and never touches avatar_url or bio, which you can fill in here by hand.
create table if not exists public.authors (
  id          text primary key check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) between 2 and 64),
  name        text not null,
  url         text,
  avatar_url  text,
  bio         text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create or replace function public.touch_updated_at()
returns trigger as $$
begin
  new.updated_at := now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists authors_touch on public.authors;
create trigger authors_touch before update on public.authors for each row execute function public.touch_updated_at();

alter table public.authors enable row level security;
drop policy if exists "Authors are readable by everyone" on public.authors;
create policy "Authors are readable by everyone" on public.authors for select using (true);

create table if not exists public.templates (
  id                uuid primary key default gen_random_uuid(),

  -- identity (what the API calls `id`)
  slug              text unique not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 3 and 64),
  version           text not null,

  -- what a card shows
  name              text not null,
  tagline           text,
  description       text not null,
  tags              text[] not null default '{}',
  language          text not null default 'en',
  author_id         text not null references public.authors (id),
  license           text,
  cover_url         text,
  cover_alt         text,

  -- the root: the entity that IS the solution (its graph is what the site draws)
  root_kind         text not null check (root_kind in ('agent', 'team', 'workflow')),
  root_id           text not null,
  root_name         text not null,

  -- derived at publication from the file (never typed by hand)
  counts            jsonb not null,
  requires          jsonb not null default '{"credentials": [], "plugins": []}',
  contents          jsonb not null,
  size_bytes        integer not null,
  content_hash      text not null,

  -- the file and the render input
  content           jsonb not null,
  root_view         jsonb not null,

  -- full-text search over name, tagline, description and tags (kept by a trigger: array_to_string is not immutable)
  search            tsvector,

  template_created_at timestamptz,

  -- future marketplace fields — unused by v1 (read-only catalogue)
  visibility        text not null default 'public' check (visibility in ('public', 'private', 'pending')),
  status            text not null default 'published' check (status in ('draft', 'pending', 'published', 'rejected')),
  rating            numeric,
  price             numeric,

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index if not exists templates_tags_gin     on public.templates using gin (tags);
create index if not exists templates_search_gin   on public.templates using gin (search);
create index if not exists templates_language_idx on public.templates (language);
create index if not exists templates_author_idx   on public.templates (author_id);
create index if not exists templates_status_idx2  on public.templates (status);

-- Search vector + updated_at, on every write.
create or replace function public.templates_before_write()
returns trigger as $$
begin
  new.search :=
    setweight(to_tsvector('simple', coalesce(new.name, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(new.tagline, '')), 'B') ||
    setweight(to_tsvector('simple', array_to_string(new.tags, ' ')), 'B') ||
    setweight(to_tsvector('simple', coalesce(new.description, '')), 'C');
  new.updated_at := now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists templates_before_write on public.templates;
create trigger templates_before_write
  before insert or update on public.templates
  for each row execute function public.templates_before_write();

-- Public read access (the API reads with the service_role key server-side, but RLS is on from day one so that switching the API to
-- the anon key later is a no-op). Writes are only possible with the service_role key (the publishing script).
alter table public.templates enable row level security;

drop policy if exists "Public templates are readable by everyone" on public.templates;
create policy "Public templates are readable by everyone"
  on public.templates for select
  using (visibility = 'public' and status = 'published');

-- Cover pictures: a public bucket, readable by everyone, written only with the service_role key.
insert into storage.buckets (id, name, public)
values ('template-covers', 'template-covers', true)
on conflict (id) do update set public = true;

drop policy if exists "Template covers are readable by everyone" on storage.objects;
create policy "Template covers are readable by everyone"
  on storage.objects for select
  using (bucket_id = 'template-covers');

-- -----------------------------------------------------------------------------------------------------------------------------
-- LAST STEP, DISABLED ON PURPOSE. Once the new catalogue is published and you do not need the old rows any more, run this block
-- (remove the leading "-- ") to delete the old per-item table. It cannot be undone.
-- -----------------------------------------------------------------------------------------------------------------------------
-- drop table if exists public.templates_legacy;
