import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type AppListed, type AppPublishingStore, type AppSubmission, appCatalogueForModerators, appSubmissionFiles, approveAppSubmission, myApps, rejectAppSubmission, startAppUpload, submitApp, withdrawApp } from '../src/lib/apps/app-publishing.ts'
import type { Result } from '../src/lib/catalog.ts'
import type { Publisher } from '../src/lib/publish-token.ts'
import type { Author } from '../src/lib/publishing.ts'

function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(64)
  b.writeUInt32BE(0x89504e47, 0)
  b.writeUInt32BE(0x0d0a1a0a, 4)
  b.writeUInt32BE(13, 8)
  b.write('IHDR', 12, 'ascii')
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}

const sheet = (extra: Record<string, unknown> = {}) => ({
  schema: 'agentivity.app',
  schemaVersion: 1,
  id: 'momentum',
  version: '1.0.0',
  name: 'Momentum',
  description: 'An app built around a conversation with a team of AI coaches.',
  tags: ['fitness'],
  language: 'en',
  author: { name: 'Whoever the sheet says' },
  links: { code: 'https://git.example.org/me/momentum', page: 'https://momentum.example.com' },
  codeLicense: 'MIT',
  sdk: 'react',
  template: 'momentum-coaches',
  media: { cover: { file: 'cover.png', alt: 'The app' }, screenshots: [{ file: 'home.png', alt: 'Home' }] },
  ...extra,
})

const labs: Author = { id: 'agentivity-labs', name: 'Agentivity Labs', url: 'https://www.agentivity.io' }
const jane: Author = { id: 'jane', name: 'Jane', url: null }
const person = (personId: string): Publisher => ({ personId, email: `${personId}@example.com`, workspace: 'ws', trusted: true })

function fakeStore() {
  const authors = new Map<string, Author>([['p-labs', labs], ['p-jane', jane]])
  const sent = new Map<string, Map<string, Buffer>>()
  const submissions = new Map<string, AppSubmission>()
  const apps = new Map<string, AppListed>()
  const stored = new Map<string, Buffer>()
  const published: { row: Record<string, unknown>; media: Record<string, unknown>[] }[] = []
  let next = 0
  const store: AppPublishingStore = {
    async authorOfPerson(personId) { return authors.get(personId) ?? null },
    async author(id) { const a = [...authors.values()].find((x) => x.id === id); return a ? { author: a } : null },
    async appListed(slug) { return apps.get(slug) ?? null },
    async appsOfAuthor(authorId) { return [...apps.values()].filter((a) => a.authorId === authorId) },
    async templateOnline(slug) { return slug === 'momentum-coaches' },
    async submission(id) { return submissions.get(id) ?? null },
    async submissions(filter) {
      return [...submissions.values()].filter((s) => (!filter.slug || s.slug === filter.slug) && (!filter.personId || s.personId === filter.personId) && (!filter.status || s.status === filter.status))
    },
    async addSubmission(s) { submissions.set(s.id, s) },
    async updateSubmission(id, patch) { submissions.set(id, { ...submissions.get(id)!, ...patch }) },
    async createUploads(personId, names) {
      const uploadId = `upload-${String(++next).padStart(4, '0')}`
      return { uploadId, folder: `${personId}/${uploadId}`, uploads: names.map((name) => ({ name, uploadUrl: `https://storage.example/${personId}/${uploadId}/${name}` })) }
    },
    async readSent(folder) { return sent.get(folder) ?? new Map() },
    async signedFiles(folder) { return [...(sent.get(folder) ?? new Map()).entries()].map(([name, bytes]) => ({ name, url: `https://signed.example/${folder}/${name}`, bytes: bytes.length })) },
    async allApps() { return [...apps.values()] },
    async storeMedia(objectName, bytes) { stored.set(objectName, bytes) },
    publicUrlOf(objectName, version) { return `https://cdn.example/${objectName}?v=${version}` },
    async publishApp(row, media) {
      published.push({ row, media })
      apps.set(String(row.slug), { slug: String(row.slug), version: String(row.version), name: String(row.name), authorId: String(row.author_id), status: 'published' })
    },
    async setAppStatus(slug, status) { apps.set(slug, { ...apps.get(slug)!, status }) },
    async linkAnswers(url) { return !url.includes('dead') },
  }
  /** What a workspace would PUT at the addresses it was given. */
  const send = (personId: string, uploadId: string, files: Record<string, Buffer | object>) =>
    sent.set(`${personId}/${uploadId}`, new Map(Object.entries(files).map(([name, value]) => [name, Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value))])))
  return { store, send, submissions, apps, stored, published }
}

const dataOf = (result: Result) => {
  assert.equal(result.kind, 'data', result.kind === 'error' ? `${result.code}: ${result.message}` : '')
  return (result as { data: any }).data
}

async function sendSheet(fake: ReturnType<typeof fakeStore>, personId: string, manifest = sheet(), open = false) {
  const slot = dataOf(await startAppUpload(fake.store, person(personId), { files: ['agentivity.app.json', 'cover.png', 'home.png'] }))
  fake.send(personId, slot.uploadId, { 'agentivity.app.json': manifest, 'cover.png': png(1200, 800), 'home.png': png(780, 1688) })
  return { slot, result: await submitApp(fake.store, person(personId), { uploadId: slot.uploadId }, { open }) }
}

describe('sending the sheet of a VibeApp', () => {
  it('gives one address per file, and needs the sheet among them', async () => {
    const fake = fakeStore()
    const slot = dataOf(await startAppUpload(fake.store, person('p-labs'), { files: ['agentivity.app.json', 'cover.png'] }))
    assert.deepEqual(slot.uploads.map((u: { name: string }) => u.name), ['agentivity.app.json', 'cover.png'])
    const without = await startAppUpload(fake.store, person('p-labs'), { files: ['cover.png'] })
    assert.ok(without.kind === 'error' && without.code === 'manifest_required')
    const escaping = await startAppUpload(fake.store, person('p-labs'), { files: ['agentivity.app.json', '../x.png'] })
    assert.ok(escaping.kind === 'error' && escaping.code === 'invalid_file_name')
  })

  it('counts the portraits of its team apart: a full sheet with a team of 13 is sent, 16 media and more are not', async () => {
    const fake = fakeStore()
    const media = ['agentivity.app.json', 'cover.png', ...Array.from({ length: 14 }, (_, i) => `screen-${i}.png`)]
    const team = Array.from({ length: 13 }, (_, i) => `team-agent-${i}.webp`)
    assert.equal(dataOf(await startAppUpload(fake.store, person('p-labs'), { files: [...media, ...team] })).uploads.length, 29)
    const tooMany = await startAppUpload(fake.store, person('p-labs'), { files: [...media, 'one-more.png'] })
    assert.ok(tooMany.kind === 'error' && tooMany.code === 'too_many_files')
    const tooBig = await startAppUpload(fake.store, person('p-labs'), { files: ['agentivity.app.json', ...Array.from({ length: 61 }, (_, i) => `team-${i}.webp`)] })
    assert.ok(tooBig.kind === 'error' && tooBig.code === 'too_many_files')
  })

  it('waits for a moderator, under the name of who sent it, even when they are trusted', async () => {
    const fake = fakeStore()
    const { result } = await sendSheet(fake, 'p-labs')
    const sent = dataOf(result)
    assert.equal(sent.status, 'pending')
    assert.equal(sent.summary.template, 'momentum-coaches')
    assert.equal(sent.summary.media, 2)
    assert.equal([...fake.submissions.values()][0].authorId, 'agentivity-labs')
    assert.equal(fake.published.length, 0)
  })

  it('is open only to Agentivity Labs until the sending is opened', async () => {
    const closed = await sendSheet(fakeStore(), 'p-jane')
    assert.ok(closed.result.kind === 'error' && closed.result.code === 'apps_not_open')
    const opened = await sendSheet(fakeStore(), 'p-jane', sheet(), true)
    assert.equal(dataOf(opened.result).status, 'pending')
  })

  it('refuses a sheet built on a Template that is not online, and one that breaks the rules', async () => {
    const offline = await sendSheet(fakeStore(), 'p-labs', sheet({ template: 'not-there' }))
    assert.ok(offline.result.kind === 'error' && offline.result.code === 'template_not_online')
    const broken = await sendSheet(fakeStore(), 'p-labs', sheet({ links: { code: 'http://insecure.example', page: 'https://x.example' } }))
    assert.ok(broken.result.kind === 'error' && broken.result.code === 'app_not_valid')
  })

  it('tells the moderator when a link does not answer', async () => {
    const fake = fakeStore()
    const { result } = await sendSheet(fake, 'p-labs', sheet({ links: { code: 'https://dead.example/code', page: 'https://momentum.example.com' } }))
    dataOf(result)
    assert.ok([...fake.submissions.values()][0].warnings.some((w) => w.includes('code link does not answer')))
  })
})

describe('moderating the sheets of VibeApps', () => {
  it('approves one: its media stored where they are served, its row and media rows written, under its author', async () => {
    const fake = fakeStore()
    const { slot } = await sendSheet(fake, 'p-labs')
    const approved = dataOf(await approveAppSubmission(fake.store, slot.uploadId, 'Ops'))
    assert.equal(approved.status, 'approved')
    assert.deepEqual([...fake.stored.keys()].sort(), ['momentum/cover.png', 'momentum/home.png'])
    const [{ row, media }] = fake.published
    assert.equal(row.author_id, 'agentivity-labs')
    assert.equal(row.template_slug, 'momentum-coaches')
    assert.equal(media.length, 2)
    assert.match(String(media[0].url), /^https:\/\/cdn\.example\/momentum\//)
    assert.deepEqual(dataOf(await myApps(fake.store, person('p-labs'))).map((a: { id: string; online: unknown }) => [a.id, a.online]), [['momentum', { version: '1.0.0', status: 'published' }]])
  })

  it('shows the moderator the sheet as sent and its media at signed addresses, and lists the VibeApps of the catalogue', async () => {
    const fake = fakeStore()
    const { slot } = await sendSheet(fake, 'p-labs')
    const read = dataOf(await appSubmissionFiles(fake.store, slot.uploadId))
    assert.equal(read.sheet.id, 'momentum')
    assert.deepEqual(read.files.map((f: { name: string }) => f.name).sort(), ['cover.png', 'home.png'])
    assert.match(read.files[0].url, /^https:\/\/signed\.example\//)
    dataOf(await approveAppSubmission(fake.store, slot.uploadId, 'Ops'))
    assert.deepEqual(dataOf(await appCatalogueForModerators(fake.store)), [{ id: 'momentum', name: 'Momentum', version: '1.0.0', authorId: 'agentivity-labs', status: 'published' }])
  })

  it('refuses one with a reason, needs a higher version to send again, and withdraws a VibeApp', async () => {
    const fake = fakeStore()
    const first = await sendSheet(fake, 'p-labs')
    dataOf(await approveAppSubmission(fake.store, first.slot.uploadId, 'Ops'))
    const same = await sendSheet(fake, 'p-labs')
    assert.ok(same.result.kind === 'error' && same.result.code === 'version_not_newer')

    const second = await sendSheet(fake, 'p-labs', sheet({ version: '1.1.0' }))
    const noReason = await rejectAppSubmission(fake.store, second.slot.uploadId, 'Ops', {})
    assert.ok(noReason.kind === 'error' && noReason.code === 'reason_required')
    assert.equal(dataOf(await rejectAppSubmission(fake.store, second.slot.uploadId, 'Ops', { reason: 'The demo does not open.' })).reason, 'The demo does not open.')

    assert.deepEqual(dataOf(await withdrawApp(fake.store, 'momentum')), { id: 'momentum', status: 'withdrawn' })
  })
})
