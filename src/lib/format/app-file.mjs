// What the marketplace keeps of an App, from its validated manifest and its media: the row of public.apps, the rows of
// public.app_media, and the files to upload to the bucket app-media. Pure: the script does the writing. Zero dependencies.
import { createHash } from 'node:crypto';
import { MEDIA_FORMATS } from './app-media.mjs';
import { authorOf, stableJson } from './template-file.mjs';

export const APP_MEDIA_BUCKET = 'app-media';

/** The name a media file is stored under: `<app id>/<file name>`, its folders flattened. */
export function objectNameOf(appId, fileName) {
  const base = fileName.replace(/\\/g, '/').split('/').filter(Boolean).join('-').toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
  return `${appId}/${base}`;
}

/**
 * @param {object} manifest
 * @param {object[]} media
 * @param {{ publicUrlOf: (objectName: string, version: string) => string, team?: { count: number, noun: string | null, members: object[] } | null }} options
 * The uploads, rows and public URLs of an App. `publicUrlOf(objectName, version)` says where a stored file is served (the script
 * knows the Supabase address); a file's version is the start of its hash, so a changed file is fetched again by browsers.
 */
export function deriveApp(manifest, media, { publicUrlOf, team = null }) {
  const files = new Map(); // objectName -> upload
  const urlOf = (file) => {
    const objectName = objectNameOf(manifest.id, file.name);
    const hash = createHash('sha256').update(file.bytes).digest('hex');
    if (!files.has(objectName)) files.set(objectName, { objectName, mime: MEDIA_FORMATS[file.format === 'jpeg' ? 'jpg' : file.format], bytes: file.bytes, hash });
    return publicUrlOf(objectName, hash.slice(0, 10));
  };

  const mediaRows = media.map((m) => ({
    kind: m.kind,
    ratio: m.ratio,
    format: m.format,
    url: urlOf(m),
    alt: m.alt,
    bytes: m.bytes.length,
    width: m.width,
    height: m.height,
    duration_s: m.durationS ?? null,
    poster_url: m.poster ? urlOf(m.poster) : null,
    sort: m.sort,
  }));

  // The manifest as published: the media given by their stored addresses, never by the names of the author's files.
  const cover = mediaRows.find((r) => r.kind === 'cover');
  const stored = {
    ...manifest,
    media: {
      cover: cover ? { url: cover.url, alt: cover.alt, width: cover.width, height: cover.height } : null,
      promo: mediaRows.filter((r) => r.kind === 'promo').map(({ ratio, format, url, width, height, duration_s, poster_url }) => ({ ratio, format, url, width, height, durationS: duration_s, posterUrl: poster_url })),
      screenshots: mediaRows.filter((r) => r.kind === 'screenshot').map(({ url, alt, width, height }) => ({ url, alt, width, height })),
    },
    // Its team as the catalogue serves it: each portrait at its stored address, stored like the other media.
    team: team
      ? {
          count: team.count,
          noun: team.noun,
          members: team.members.map((m) => ({ name: m.name, role: m.role, lead: m.lead, imageUrl: m.image ? urlOf(m.image) : null })),
        }
      : null,
  };
  const mediaHash = [...files.values()].map((f) => `${f.objectName}:${f.hash}`).sort().join('|');
  const { media: _media, ...described } = manifest;
  const contentHash = createHash('sha256').update(stableJson(described)).update(mediaHash).digest('hex');

  const row = {
    slug: manifest.id,
    version: manifest.version,
    name: manifest.name,
    tagline: manifest.tagline ?? null,
    description: manifest.description,
    tags: manifest.tags,
    language: manifest.language,
    author_id: authorOf(manifest).id,
    code_url: manifest.links.code,
    page_url: manifest.links.page ?? null,
    demo_url: manifest.links.demo ?? null,
    code_license: manifest.codeLicense,
    sdk: manifest.sdk,
    template_slug: manifest.template ?? null,
    manifest: stored,
    content_hash: contentHash,
    status: 'published',
    visibility: 'public',
  };

  return { row, mediaRows, uploads: [...files.values()], author: authorOf(manifest) };
}
