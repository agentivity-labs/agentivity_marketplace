-- Apps in the marketplace: an application built with Agentivity (its own code, its own page), shown in Synergi with its media.
-- An App is NOT a Template: it has its own tables, its own format (agentivity.app.json) and its own routes (/api/v1/apps). It may
-- name the Template it is built on (template_slug), read at the time it is shown: nothing of the Template is copied here.
-- Only the authors are shared with the Templates: a person publishes under one name, whatever they publish.
--
-- Run by hand in the Supabase SQL editor, once the founder has said yes. Can be run twice.

create table if not exists public.apps (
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

  -- where the App lives: free URLs, the author's own repository and site allowed
  code_url          text not null check (code_url ~ '^https://'),
  page_url          text not null check (page_url ~ '^https://'),
  demo_url          text check (demo_url is null or demo_url ~ '^https://'),

  -- how it is made
  code_license      text not null,
  sdk               text not null check (sdk in ('react', 'flutter', 'other')),

  -- the Template it is built on, when there is one (a slug of public.templates, read when the App is shown; no copy)
  template_slug     text,

  -- the manifest as published (media given by their stored URLs)
  manifest          jsonb not null,
  content_hash      text not null,

  search            tsvector,

  status            text not null default 'published' check (status in ('draft', 'pending', 'published', 'rejected', 'withdrawn')),
  visibility        text not null default 'public' check (visibility in ('public', 'private')),
  published_at      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index if not exists apps_tags_gin     on public.apps using gin (tags);
create index if not exists apps_search_gin   on public.apps using gin (search);
create index if not exists apps_author_idx   on public.apps (author_id);
create index if not exists apps_status_idx   on public.apps (status);
create index if not exists apps_sdk_idx      on public.apps (sdk);
create index if not exists apps_template_idx on public.apps (template_slug);

create or replace function public.apps_before_write()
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

drop trigger if exists apps_before_write on public.apps;
create trigger apps_before_write
  before insert or update on public.apps
  for each row execute function public.apps_before_write();

alter table public.apps enable row level security;

drop policy if exists "Public apps are readable by everyone" on public.apps;
create policy "Public apps are readable by everyone"
  on public.apps for select
  using (visibility = 'public' and status = 'published');

-- The media of an App, one row per file: its cover, its promo animation in each ratio (MP4, with a GIF for where video does not
-- play), its screenshots. Kept in the public bucket app-media under <slug>/<file>.
create table if not exists public.app_media (
  id          uuid primary key default gen_random_uuid(),
  app_id      uuid not null references public.apps (id) on delete cascade,
  kind        text not null check (kind in ('cover', 'promo', 'screenshot')),
  ratio       text check (ratio is null or ratio in ('16:9', '1:1', '9:16')),
  format      text not null check (format in ('mp4', 'gif', 'png', 'jpeg', 'webp')),
  url         text not null,
  alt         text,
  bytes       integer not null,
  width       integer,
  height      integer,
  duration_s  numeric,
  poster_url  text,
  sort        integer not null default 0,
  created_at  timestamptz not null default now()
);

create index if not exists app_media_app_idx on public.app_media (app_id, kind, sort);

alter table public.app_media enable row level security;

drop policy if exists "Media of public apps are readable by everyone" on public.app_media;
create policy "Media of public apps are readable by everyone"
  on public.app_media for select
  using (exists (select 1 from public.apps a where a.id = app_id and a.visibility = 'public' and a.status = 'published'));

-- The media files: a public bucket, readable by everyone, written only with the service_role key. Its size limit is that of the
-- largest file an App may have (a promo MP4, 40 MB); each kind's own limit is checked by the rules (validate-app.mjs).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('app-media', 'app-media', true, 41943040, array['video/mp4', 'image/gif', 'image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "App media are readable by everyone" on storage.objects;
create policy "App media are readable by everyone"
  on storage.objects for select
  using (bucket_id = 'app-media');

-- What a person sent from their workspace: the sheet of a VibeApp and its media, waiting for a moderator (always: a VibeApp is
-- never published without review). Its id is the one of the upload: the files wait at app-submissions/<person_id>/<id>/<name>.
create table if not exists public.app_submissions (
  id            text primary key,
  slug          text not null,
  version       text not null,
  author_id     text not null references public.authors (id),
  person_id     text not null,
  email         text not null,
  workspace     text,
  status        text not null check (status in ('pending', 'approved', 'rejected', 'withdrawn')),
  reason        text,
  folder        text not null,
  summary       jsonb not null,
  warnings      jsonb not null default '[]',
  submitted_at  timestamptz not null default now(),
  reviewed_at   timestamptz,
  reviewed_by   text
);

create index if not exists app_submissions_status_idx on public.app_submissions (status, submitted_at);
create index if not exists app_submissions_slug_idx   on public.app_submissions (slug);
create index if not exists app_submissions_person_idx on public.app_submissions (person_id);

-- Only the service role: an email and a workspace are in there.
alter table public.app_submissions enable row level security;

-- The files sent, private: read by the API (to check and publish them) and by the moderators through it.
insert into storage.buckets (id, name, public, file_size_limit)
values ('app-submissions', 'app-submissions', false, 41943040)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;
