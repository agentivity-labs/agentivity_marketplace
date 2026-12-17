-- updated_at of a Template or an App says when its content last changed, not when it was last written: a sync or a change of
-- status that leaves the content as it was keeps the date (the sitemap's lastmod reads it). The content is its content_hash.
-- Run once in the Supabase SQL Editor. The dates already there stay as they are.

create or replace function public.templates_before_write()
returns trigger as $$
begin
  new.search :=
    setweight(to_tsvector('simple', coalesce(new.name, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(new.tagline, '')), 'B') ||
    setweight(to_tsvector('simple', array_to_string(new.tags, ' ')), 'B') ||
    setweight(to_tsvector('simple', coalesce(new.description, '')), 'C');
  if tg_op = 'INSERT' or new.content_hash is distinct from old.content_hash then
    new.updated_at := now();
  else
    new.updated_at := old.updated_at;
  end if;
  return new;
end;
$$ language plpgsql;

create or replace function public.apps_before_write()
returns trigger as $$
begin
  new.search :=
    setweight(to_tsvector('simple', coalesce(new.name, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(new.tagline, '')), 'B') ||
    setweight(to_tsvector('simple', array_to_string(new.tags, ' ')), 'B') ||
    setweight(to_tsvector('simple', coalesce(new.description, '')), 'C');
  if tg_op = 'INSERT' or new.content_hash is distinct from old.content_hash then
    new.updated_at := now();
  else
    new.updated_at := old.updated_at;
  end if;
  return new;
end;
$$ language plpgsql;
