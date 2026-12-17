// An App is checked for what it really is: its links, its licence and SDK, and media read from their bytes (a "16:9" video that is
// not 16:9, a PNG that is not one, a file outside its folder are refused).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { deriveApp, objectNameOf } from '../src/lib/format/app-file.mjs';
import { isOfRatio, probeMedia } from '../src/lib/format/app-media.mjs';
import { folderReader, mapReader, validateApp } from '../src/lib/format/validate-app.mjs';

/** A PNG header of a given size (enough for the reader: it only reads the IHDR). */
function png(width, height) {
  const b = Buffer.alloc(64);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(0x0d0a1a0a, 4);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

function gif(width, height) {
  const b = Buffer.alloc(32);
  b.write('GIF89a', 0, 'ascii');
  b.writeUInt16LE(width, 6);
  b.writeUInt16LE(height, 8);
  return b;
}

const box = (type, ...parts) => {
  const content = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + content.length, 0);
  head.write(type, 4, 'ascii');
  return Buffer.concat([head, content]);
};

/** The smallest MP4 the reader understands: ftyp, then moov with its movie header (time) and one track header (size). */
function mp4(width, height, seconds) {
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12); // timescale
  mvhd.writeUInt32BE(Math.round(seconds * 1000), 16); // duration
  const tkhd = Buffer.alloc(84);
  tkhd.writeUInt32BE(width * 65536, 76);
  tkhd.writeUInt32BE(height * 65536, 80);
  return Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('moov', box('mvhd', mvhd), box('trak', box('tkhd', tkhd)))]);
}

function folderWith(files) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'app-'));
  for (const [name, bytes] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), bytes);
  }
  return folder;
}

const manifest = (extra = {}) => ({
  schema: 'agentivity.app',
  schemaVersion: 1,
  id: 'momentum',
  version: '1.0.0',
  name: 'Momentum',
  tagline: 'A team of AI coaches builds your training plan with you.',
  description: 'An app built around a conversation with a team of AI coaches.',
  tags: ['fitness'],
  language: 'en',
  author: { name: 'Agentivity Labs' },
  links: { code: 'https://git.example.org/me/momentum', page: 'https://momentum.example.com' },
  codeLicense: 'MIT',
  sdk: 'react',
  template: 'momentum-coaches',
  media: {
    cover: { file: 'media/cover.png', alt: 'The app' },
    promo: [{ ratio: '16:9', mp4: 'media/promo.mp4', gif: 'media/promo.gif', poster: 'media/poster.png' }],
    screenshots: [{ file: 'media/home.png', alt: 'Home' }],
  },
  ...extra,
});

const goodFolder = () =>
  folderWith({
    'media/cover.png': png(1200, 800),
    'media/promo.mp4': mp4(1920, 1080, 12),
    'media/promo.gif': gif(1280, 720),
    'media/poster.png': png(1920, 1080),
    'media/home.png': png(780, 1688),
  });

describe('reading media from their bytes', () => {
  it('gives the size of a picture and the size and length of a video', () => {
    assert.deepEqual(probeMedia(png(1200, 800), 'png'), { format: 'png', width: 1200, height: 800 });
    assert.deepEqual(probeMedia(gif(640, 640), 'gif'), { format: 'gif', width: 640, height: 640 });
    assert.deepEqual(probeMedia(mp4(1080, 1920, 30.5), 'mp4'), { format: 'mp4', width: 1080, height: 1920, durationS: 30.5 });
    assert.equal(probeMedia(gif(10, 10), 'png'), undefined);
    assert.ok(isOfRatio(1280, 720, '16:9') && isOfRatio(1080, 1080, '1:1') && isOfRatio(1080, 1920, '9:16'));
    assert.ok(!isOfRatio(1200, 800, '16:9'));
  });
});

describe('the rules of an App', () => {
  it('takes an App with its own links, its licence, its SDK and media of the right kind', () => {
    const result = validateApp(manifest(), { readFile: folderReader(goodFolder()) });
    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.media.map((m) => `${m.kind}:${m.format}`), ['cover:png', 'promo:mp4', 'promo:gif', 'screenshot:png']);
  });

  it('allows any https address for the code and the page, and refuses the rest', () => {
    const result = validateApp(manifest({ links: { code: 'http://insecure.example/code', page: 'not a url', demo: 'ftp://demo.example' } }), { readFile: folderReader(goodFolder()) });
    assert.deepEqual(result.problems.map((p) => p.code).sort(), ['invalid_code_link', 'invalid_demo_link', 'invalid_page_link']);
  });

  it('takes an App without a page of its own: its sheet in the catalogue is its page', () => {
    const result = validateApp(manifest({ links: { code: 'https://git.example.org/me/momentum' } }), { readFile: folderReader(goodFolder()) });
    assert.deepEqual(result.problems, []);
  });

  it('refuses a missing licence and an unknown SDK', () => {
    const result = validateApp(manifest({ codeLicense: '', sdk: 'vue' }), { readFile: folderReader(goodFolder()) });
    assert.deepEqual(result.problems.map((p) => p.code).sort(), ['invalid_code_license', 'invalid_sdk']);
  });

  it('refuses a promo that is not of its ratio, or too long', () => {
    const folder = folderWith({ 'media/cover.png': png(1200, 800), 'media/promo.mp4': mp4(1200, 800, 90), 'media/home.png': png(780, 1688) });
    const result = validateApp(manifest({ media: { ...manifest().media, promo: [{ ratio: '16:9', mp4: 'media/promo.mp4' }] } }), { readFile: folderReader(folder) });
    assert.deepEqual(result.problems.map((p) => p.code).sort(), ['video_too_long', 'wrong_ratio']);
    assert.ok(result.warnings.some((w) => w.code === 'no_gif'));
  });

  it('refuses a picture that is not what its name says, and a file outside the folder of the App', () => {
    const folder = folderWith({ 'media/cover.png': gif(1200, 800), 'media/home.png': png(780, 1688), 'media/promo.mp4': mp4(1920, 1080, 10), 'media/promo.gif': gif(1280, 720), 'media/poster.png': png(1920, 1080) });
    const result = validateApp(manifest({ media: { ...manifest().media, screenshots: [{ file: '../../etc/passwd.png', alt: 'x' }] } }), { readFile: folderReader(folder) });
    assert.deepEqual(result.problems.map((p) => p.code).sort(), ['missing_media_file', 'unreadable_media']);
  });

  it('reads the files sent with a manifest as well as a folder', () => {
    const sent = new Map([['cover.png', png(1200, 800)]]);
    const result = validateApp(manifest({ media: { cover: { file: 'cover.png', alt: 'The app' } } }), { readFile: mapReader(sent) });
    assert.ok(result.ok, JSON.stringify(result.problems));
  });

  it('needs a cover with what it shows, and accepts an App without a promo yet', () => {
    const folder = folderWith({ 'media/cover.png': png(1200, 800), 'media/home.png': png(780, 1688) });
    const without = manifest({ media: { cover: { file: 'media/cover.png' }, screenshots: [{ file: 'media/home.png', alt: 'Home' }] } });
    assert.deepEqual(validateApp(without, { readFile: folderReader(folder) }).problems.map((p) => p.code), ['missing_alt']);
    without.media.cover.alt = 'The app';
    const result = validateApp(without, { readFile: folderReader(folder) });
    assert.ok(result.ok);
    assert.ok(result.warnings.some((w) => w.code === 'no_promo'));
  });
});

describe('what the marketplace keeps of an App', () => {
  it('stores the media under the App, gives the manifest their addresses, and changes its hash only when something changes', () => {
    const folder = goodFolder();
    const { media } = validateApp(manifest(), { readFile: folderReader(folder) });
    const publicUrlOf = (name, v) => `https://cdn.example/${name}?v=${v}`;
    const app = deriveApp(manifest(), media, { publicUrlOf });

    assert.equal(app.row.slug, 'momentum');
    assert.equal(app.row.template_slug, 'momentum-coaches');
    assert.equal(app.row.code_url, 'https://git.example.org/me/momentum');
    assert.equal(app.author.id, 'agentivity-labs');
    assert.deepEqual(app.uploads.map((u) => u.objectName).sort(), ['momentum/media-cover.png', 'momentum/media-home.png', 'momentum/media-poster.png', 'momentum/media-promo.gif', 'momentum/media-promo.mp4']);
    const promo = app.mediaRows.find((m) => m.format === 'mp4');
    assert.match(promo.url, /^https:\/\/cdn\.example\/momentum\/media-promo\.mp4\?v=[0-9a-f]{10}$/);
    assert.match(promo.poster_url, /media-poster\.png/);
    assert.equal(app.row.manifest.media.cover.url, app.mediaRows[0].url);
    assert.ok(!JSON.stringify(app.row.manifest).includes('media/cover.png'), 'the stored manifest names no file of the author');

    assert.equal(deriveApp(manifest(), media, { publicUrlOf }).row.content_hash, app.row.content_hash);
    assert.notEqual(deriveApp(manifest({ tagline: 'Another line.' }), media, { publicUrlOf }).row.content_hash, app.row.content_hash);
    assert.equal(objectNameOf('momentum', 'docs\\App\\Cover Final.PNG'), 'momentum/docs-app-cover-final.png');
  });
});

describe('the team of an App', () => {
  const team = {
    count: 5,
    noun: 'coaches',
    members: [
      { name: 'Head Coach', role: 'Leads the plan.', lead: true, image: 'team/head.png' },
      { name: 'Nutritionist', role: 'Plans the meals.', image: 'team/food.png' },
    ],
  };
  const folder = () => folderWith({
    'media/cover.png': png(1200, 800),
    'media/home.png': png(780, 1688),
    'team/head.png': png(512, 512),
    'team/food.png': png(512, 300),
  });
  const sheet = (t) => manifest({ media: { cover: { file: 'media/cover.png', alt: 'The app' }, screenshots: [{ file: 'media/home.png', alt: 'Home' }] }, team: t });

  it('travels with its portraits, read as the media are, and is stored at their addresses', () => {
    const checked = validateApp(sheet(team), { readFile: folderReader(folder()) });
    assert.ok(checked.ok, JSON.stringify(checked.problems));
    assert.ok(checked.warnings.some((w) => w.code === 'portrait_not_square'));
    const app = deriveApp(sheet(team), checked.media, { publicUrlOf: (name, v) => `https://cdn.example/${name}?v=${v}`, team: checked.team });

    assert.deepEqual(app.row.manifest.team.members.map((m) => [m.name, m.lead]), [['Head Coach', true], ['Nutritionist', false]]);
    assert.match(app.row.manifest.team.members[0].imageUrl, /^https:\/\/cdn\.example\/momentum\/team-head\.png\?v=/);
    assert.equal(app.row.manifest.team.count, 5);
    assert.ok(app.uploads.some((u) => u.objectName === 'momentum/team-food.png'));
    assert.ok(!JSON.stringify(app.row.manifest.team).includes('team/head.png'), 'no file name of the author');
  });

  it('is refused when it lists none, counts fewer than it lists, or a portrait is not one of its files', () => {
    const codes = (t) => validateApp(sheet(t), { readFile: folderReader(folder()) }).problems.map((p) => p.code);
    assert.ok(codes({ count: 1, members: [] }).includes('invalid_team'));
    assert.ok(codes({ ...team, count: 1 }).includes('invalid_team_count'));
    assert.ok(codes({ ...team, members: [{ name: 'Ghost', image: 'team/ghost.png' }] }).includes('missing_media_file'));
    assert.ok(codes({ ...team, members: team.members.map((m) => ({ ...m, lead: true })) }).includes('invalid_team_lead'));
    assert.equal(validateApp(sheet(undefined), { readFile: folderReader(folder()) }).team, null);
  });
});
