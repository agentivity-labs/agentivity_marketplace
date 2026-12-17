// The rules an App must follow before it is published. An App is not a Template: it is an application built with Agentivity, with its
// own code and, if it has one, its own page, described by an `agentivity.app.json` beside its media. It may name the Template it is built on; it never
// carries one. Zero dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { RATIOS, formatOf, isOfRatio, probeMedia } from './app-media.mjs';

/** The files of a folder, for validateApp: a name outside the folder, or missing, is undefined. */
export function folderReader(folder) {
  const root = path.resolve(folder);
  return (name) => {
    const full = path.resolve(root, name);
    if (!full.startsWith(root + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) return undefined;
    return fs.readFileSync(full);
  };
}

/** The files sent with a manifest, for validateApp: by their names as written in it. */
export const mapReader = (files) => (name) => files.get(name);

export const APP_MANIFEST = 'agentivity.app.json';

export const APP_LIMITS = {
  mp4Bytes: 40 * 1024 * 1024,
  mp4Seconds: 60,
  gifBytes: 15 * 1024 * 1024,
  imageBytes: 2 * 1024 * 1024,
  maxScreenshots: 8,
  maxTags: 12,
  maxTeamMembers: 60,
  teamNameChars: 60,
  teamRoleChars: 140,
  coverMinWidth: 1200,
  promoMinSide: 720,
};

export const SDKS = ['react', 'flutter', 'other'];
const LANGUAGES = ['en', 'zh', 'hi', 'es', 'fr', 'ar', 'pt', 'ru', 'de', 'ja'];
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const LICENSE = /^[A-Za-z0-9][A-Za-z0-9.+-]{1,63}$/;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

function httpsUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.hostname.includes('.') ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Checks the manifest of an App and its media, read by `readFile(name)` (the bytes of a file named in the manifest, or undefined):
 * a folder on disk (folderReader) or the files sent with it (mapReader).
 * @returns {{ ok: boolean, problems: {code: string, message: string}[], warnings: {code: string, message: string}[], media: object[], team: { count: number, noun: string | null, members: object[] } | null }}
 *   `media` lists every file with what its bytes say, ready to upload when `ok`; `team` is the team of agents the App runs, each
 *   member's portrait read as the media are (null when the sheet names none).
 */
export function validateApp(manifest, { readFile }) {
  const problems = [];
  const warnings = [];
  const media = [];
  const problem = (code, message) => problems.push({ code, message });
  const warn = (code, message) => warnings.push({ code, message });

  if (!isObject(manifest)) {
    problem('not_an_object', 'The manifest must be a JSON object.');
    return { ok: false, problems, warnings, media };
  }
  if (manifest.schema !== 'agentivity.app') problem('wrong_schema', 'schema must be "agentivity.app".');
  if (manifest.schemaVersion !== 1) problem('wrong_schema_version', 'schemaVersion must be 1.');

  if (!SLUG.test(manifest.id ?? '') || manifest.id.length < 3 || manifest.id.length > 64) {
    problem('invalid_id', 'id must be a slug of 3 to 64 characters (lowercase letters, digits and dashes).');
  }
  if (!SEMVER.test(manifest.version ?? '')) problem('invalid_version', 'version must be a semantic version, such as 1.0.0.');
  if (!text(manifest.name) || manifest.name.length > 80) problem('invalid_name', 'name is required, 80 characters at most.');
  if (manifest.tagline !== undefined && (!text(manifest.tagline) || manifest.tagline.length > 140)) problem('invalid_tagline', 'tagline is a sentence of 140 characters at most.');
  if (!text(manifest.description) || manifest.description.length > 4000) problem('invalid_description', 'description is required, 4000 characters at most.');
  if (!Array.isArray(manifest.tags) || manifest.tags.length > APP_LIMITS.maxTags || manifest.tags.some((t) => !SLUG.test(t ?? '') || t.length < 2 || t.length > 32)) {
    problem('invalid_tags', `tags is a list of at most ${APP_LIMITS.maxTags} slugs of 2 to 32 characters.`);
  }
  if (!LANGUAGES.includes(manifest.language)) problem('invalid_language', `language must be one of: ${LANGUAGES.join(', ')}.`);
  if (!text(manifest.author?.name)) problem('missing_author', 'author.name is required.');
  if (manifest.author?.url !== undefined && !httpsUrl(manifest.author.url)) problem('invalid_author_url', 'author.url must be an https address.');

  // Where the App lives: any https address, the author's own repository and site included.
  if (!httpsUrl(manifest.links?.code)) problem('invalid_code_link', 'links.code is required: the https address of the code (any Git host).');
  // A page of its own is wished for, not required: without one, its sheet in the catalogue is its page.
  if (manifest.links?.page !== undefined && manifest.links.page !== null && !httpsUrl(manifest.links.page)) problem('invalid_page_link', 'links.page, when given, must be an https address: the page of the App.');
  if (manifest.links?.demo !== undefined && manifest.links.demo !== null && !httpsUrl(manifest.links.demo)) problem('invalid_demo_link', 'links.demo, when given, must be an https address.');

  if (!LICENSE.test(manifest.codeLicense ?? '')) problem('invalid_code_license', 'codeLicense is required: the licence of the code, as an SPDX id such as MIT or Apache-2.0.');
  if (!SDKS.includes(manifest.sdk)) problem('invalid_sdk', `sdk must be one of: ${SDKS.join(', ')}.`);
  if (manifest.template !== undefined && manifest.template !== null && (!SLUG.test(manifest.template) || manifest.template.length < 3)) {
    problem('invalid_template', 'template, when given, is the id of the Template the App is built on.');
  }

  // The media: files beside the manifest, each read for what it really is.
  const read = (role, file, allowed) => {
    const name = text(file);
    if (!name) {
      problem('missing_media', `${role}: a file name is required.`);
      return undefined;
    }
    const format = formatOf(name);
    if (!format || !allowed.includes(format)) {
      problem('wrong_media_format', `${role}: "${name}" must be ${allowed.join(' or ')}.`);
      return undefined;
    }
    const bytes = name.includes('..') ? undefined : readFile(name);
    if (!bytes) {
      problem('missing_media_file', `${role}: "${name}" is not one of the App's files.`);
      return undefined;
    }
    const probed = probeMedia(bytes, format);
    if (!probed) {
      problem('unreadable_media', `${role}: "${name}" is not a readable ${format} file.`);
      return undefined;
    }
    const limit = format === 'mp4' ? APP_LIMITS.mp4Bytes : format === 'gif' ? APP_LIMITS.gifBytes : APP_LIMITS.imageBytes;
    if (bytes.length > limit) problem('media_too_large', `${role}: "${name}" weighs ${Math.round(bytes.length / 1024 / 1024 * 10) / 10} MB, ${Math.round(limit / 1024 / 1024)} MB at most.`);
    if (format === 'mp4' && probed.durationS !== undefined && probed.durationS > APP_LIMITS.mp4Seconds) {
      problem('video_too_long', `${role}: "${name}" lasts ${probed.durationS} s, ${APP_LIMITS.mp4Seconds} s at most.`);
    }
    return { name, format, bytes, ...probed };
  };

  const m = isObject(manifest.media) ? manifest.media : {};
  const cover = isObject(m.cover) ? read('media.cover', m.cover.file, ['png', 'jpeg', 'webp']) : (problem('missing_cover', 'media.cover is required: { file, alt }.'), undefined);
  if (cover) {
    if (!text(m.cover.alt)) problem('missing_alt', 'media.cover.alt is required: what the picture shows.');
    if (cover.width < APP_LIMITS.coverMinWidth) warn('small_cover', `The cover is ${cover.width} px wide: ${APP_LIMITS.coverMinWidth} px or more looks sharp on a large screen.`);
    media.push({ kind: 'cover', ratio: null, alt: text(m.cover.alt) ?? null, sort: 0, ...cover });
  }

  const promos = Array.isArray(m.promo) ? m.promo : [];
  if (m.promo !== undefined && !Array.isArray(m.promo)) problem('invalid_promo', 'media.promo is a list: one entry per ratio.');
  const seenRatios = new Set();
  promos.forEach((promo, index) => {
    const role = `media.promo[${index}]`;
    if (!isObject(promo) || !(promo.ratio in RATIOS)) {
      problem('invalid_ratio', `${role}.ratio must be one of: ${Object.keys(RATIOS).join(', ')}.`);
      return;
    }
    if (seenRatios.has(promo.ratio)) problem('duplicate_ratio', `${role}: the ratio ${promo.ratio} is given twice.`);
    seenRatios.add(promo.ratio);
    if (!promo.mp4 && !promo.gif) problem('empty_promo', `${role}: an mp4, a gif, or both.`);
    const files = [
      promo.mp4 ? read(`${role}.mp4`, promo.mp4, ['mp4']) : undefined,
      promo.gif ? read(`${role}.gif`, promo.gif, ['gif']) : undefined,
    ].filter(Boolean);
    const poster = promo.poster ? read(`${role}.poster`, promo.poster, ['png', 'jpeg', 'webp']) : undefined;
    for (const file of [...files, ...(poster ? [poster] : [])]) {
      if (!isOfRatio(file.width, file.height, promo.ratio)) problem('wrong_ratio', `${role}: "${file.name}" is ${file.width}×${file.height}, not ${promo.ratio}.`);
      if (file !== poster && Math.min(file.width, file.height) < APP_LIMITS.promoMinSide) {
        warn('small_promo', `${role}: "${file.name}" is ${file.width}×${file.height}: small for X and LinkedIn.`);
      }
    }
    if (promo.mp4 && !promo.gif) warn('no_gif', `${role}: no GIF, so where a video does not play nothing moves.`);
    files.forEach((file) => media.push({ kind: 'promo', ratio: promo.ratio, alt: text(promo.alt) ?? null, sort: index, poster: poster ?? null, ...file }));
  });
  if (promos.length === 0) warn('no_promo', 'No promo animation yet: the App is shown with its cover.');

  const shots = Array.isArray(m.screenshots) ? m.screenshots : [];
  if (m.screenshots !== undefined && !Array.isArray(m.screenshots)) problem('invalid_screenshots', 'media.screenshots is a list of { file, alt }.');
  if (shots.length > APP_LIMITS.maxScreenshots) problem('too_many_screenshots', `${APP_LIMITS.maxScreenshots} screenshots at most.`);
  shots.slice(0, APP_LIMITS.maxScreenshots).forEach((shot, index) => {
    const role = `media.screenshots[${index}]`;
    const file = isObject(shot) ? read(role, shot.file, ['png', 'jpeg', 'webp']) : (problem('invalid_screenshot', `${role} must be { file, alt }.`), undefined);
    if (!file) return;
    if (!text(shot.alt)) problem('missing_alt', `${role}.alt is required: what the screenshot shows.`);
    media.push({ kind: 'screenshot', ratio: null, alt: text(shot.alt) ?? null, sort: index, ...file });
  });

  // The team of agents the App runs, sent from the workspace with it: how many, each one's name, a line on what it does and its
  // portrait. Optional: an App without one is shown without it.
  let team = null;
  if (manifest.team !== undefined && manifest.team !== null) {
    const t = manifest.team;
    const members = isObject(t) && Array.isArray(t.members) ? t.members : null;
    if (!members || members.length === 0) problem('invalid_team', 'team, when given, is { count, members: [{ name, role, image }] } with at least one member.');
    else if (members.length > APP_LIMITS.maxTeamMembers) problem('invalid_team', `team.members: ${APP_LIMITS.maxTeamMembers} at most.`);
    else {
      if (!Number.isInteger(t.count) || t.count < members.length || t.count > 1000) problem('invalid_team_count', 'team.count is the number of agents of the team, at least as many as its members listed.');
      if (t.noun !== undefined && t.noun !== null && (!text(t.noun) || t.noun.length > 24)) problem('invalid_team_noun', 'team.noun, when given, is how its agents are called, such as "coaches" (24 characters at most).');
      const listed = [];
      members.forEach((member, index) => {
        const role = `team.members[${index}]`;
        if (!isObject(member) || !text(member.name) || member.name.length > APP_LIMITS.teamNameChars) {
          problem('invalid_team_member', `${role}.name is required, ${APP_LIMITS.teamNameChars} characters at most.`);
          return;
        }
        if (member.role !== undefined && member.role !== null && (!text(member.role) || member.role.length > APP_LIMITS.teamRoleChars)) {
          problem('invalid_team_member', `${role}.role is one line on what it does, ${APP_LIMITS.teamRoleChars} characters at most.`);
        }
        const image = member.image ? read(`${role}.image`, member.image, ['png', 'jpeg', 'webp']) : undefined;
        if (image && Math.abs(image.width - image.height) > Math.max(image.width, image.height) * 0.05) warn('portrait_not_square', `${role}: "${image.name}" is ${image.width}×${image.height}: a portrait is shown in a circle, square fits best.`);
        if (!member.image) warn('no_portrait', `${role}: "${member.name}" has no portrait.`);
        listed.push({ name: member.name.trim(), role: text(member.role) ?? null, lead: member.lead === true, image: image ?? null });
      });
      if (listed.filter((m) => m.lead).length > 1) problem('invalid_team_lead', 'team: one member at most leads it.');
      team = { count: t.count, noun: text(t.noun) ?? null, members: listed };
    }
  }

  return { ok: problems.length === 0, problems, warnings, media, team };
}
