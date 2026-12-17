// Sending the sheet of a VibeApp from a workspace: a person fills it in their Studio (its links, licence, SDK, the Template it is
// built on if any, its media) and sends it; it always waits for a moderator (no publishing without review for VibeApps). Until the
// sending of VibeApps is opened (APPS_OPEN=1), only Agentivity Labs may send one. Apart from the Templates: its own sendings, its own
// rows. Written against a small interface so it can be tested without Supabase; each call answers with a plain Result.
import type { Result } from '../catalog.ts'
import { deriveApp } from '../format/app-file.mjs'
import { APP_LIMITS, APP_MANIFEST, mapReader, validateApp } from '../format/validate-app.mjs'
import type { Publisher } from '../publish-token.ts'
import { newerVersion, type Author } from '../publishing.ts'

/** The author name that may send VibeApps before the sending is opened to everyone. */
export const FIRST_PUBLISHER = 'agentivity-labs'

export const MAX_FILES = 16

/** The portraits of its team (team-<name>.<ext>, as the workspace names them) have their own budget: one per agent shown. */
export const MAX_TEAM_FILES = APP_LIMITS.maxTeamMembers
const isPortrait = (name: string) => name.startsWith('team-')

export type AppSubmissionStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn'

export type AppSubmission = {
  id: string
  slug: string
  version: string
  authorId: string
  personId: string
  email: string
  workspace: string | null
  status: AppSubmissionStatus
  reason: string | null
  /** Where its files wait: app-submissions/<folder>/<name>. */
  folder: string
  summary: { name: string; tagline: string | null; sdk: string; codeLicense: string; links: { code: string; page: string | null; demo: string | null }; template: string | null; media: number; team?: number | null }
  warnings: string[]
  submittedAt: string
  reviewedAt: string | null
  reviewedBy: string | null
}

/** A VibeApp of the catalogue, as far as sending is concerned. */
export type AppListed = { slug: string; version: string; name: string; authorId: string; status: 'published' | 'withdrawn' }

export interface AppPublishingStore {
  authorOfPerson(personId: string): Promise<Author | null>
  author(id: string): Promise<{ author: Author } | null>
  appListed(slug: string): Promise<AppListed | null>
  appsOfAuthor(authorId: string): Promise<AppListed[]>
  /** Whether a Template is in the catalogue, published. */
  templateOnline(slug: string): Promise<boolean>
  submission(id: string): Promise<AppSubmission | null>
  submissions(filter: { slug?: string; personId?: string; status?: AppSubmissionStatus }): Promise<AppSubmission[]>
  addSubmission(submission: AppSubmission): Promise<void>
  updateSubmission(id: string, patch: Partial<Pick<AppSubmission, 'status' | 'reason' | 'reviewedAt' | 'reviewedBy'>>): Promise<void>
  /** Where the workspace sends each file straight to the storage (the API takes no large body), in a folder of the person's. */
  createUploads(personId: string, names: string[]): Promise<{ uploadId: string; folder: string; uploads: { name: string; uploadUrl: string }[] }>
  /** The files sent to a folder, by their names. */
  readSent(folder: string): Promise<Map<string, Buffer>>
  /** Addresses a moderator opens the files of a folder at for a while (the storage of the sendings is private). */
  signedFiles(folder: string): Promise<{ name: string; url: string; bytes: number }[]>
  /** Every VibeApp of the catalogue, published or withdrawn. */
  allApps(): Promise<AppListed[]>
  /** Stores a media file where the catalogue serves it. */
  storeMedia(objectName: string, bytes: Buffer, mime: string): Promise<void>
  /** Where a stored media file is served. */
  publicUrlOf(objectName: string, version: string): string
  /** Writes a VibeApp, published, and its media rows in place of those it had. */
  publishApp(row: Record<string, unknown>, media: Record<string, unknown>[]): Promise<void>
  setAppStatus(slug: string, status: 'published' | 'withdrawn'): Promise<void>
  /** Whether an address answers (a link of the sheet), for the moderator. */
  linkAnswers(url: string): Promise<boolean>
}

const error = (status: number, code: string, message: string): Result => ({ kind: 'error', status, code, message })
const data = (value: unknown): Result => ({ kind: 'data', data: value })
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

/** Where the workspace sends the sheet (agentivity.app.json) and each media file it names. */
export async function startAppUpload(store: AppPublishingStore, publisher: Publisher, body: { files?: unknown }): Promise<Result> {
  const names = Array.isArray(body.files) ? body.files.filter((n): n is string => typeof n === 'string') : []
  if (!names.includes(APP_MANIFEST)) return error(400, 'manifest_required', `Send the sheet as ${APP_MANIFEST}, with the media it names.`)
  if (names.filter((n) => !isPortrait(n)).length > MAX_FILES) return error(400, 'too_many_files', `${MAX_FILES} files at most: the sheet and its media.`)
  if (names.filter(isPortrait).length > MAX_TEAM_FILES) return error(400, 'too_many_files', `${MAX_TEAM_FILES} portraits at most for its team.`)
  const wrong = names.find((n) => !FILE_NAME.test(n) || n.includes('..'))
  if (wrong !== undefined) return error(400, 'invalid_file_name', `"${wrong}" is not a file name this accepts: letters, digits, dots, dashes and underscores.`)
  if (new Set(names).size !== names.length) return error(400, 'duplicate_file_name', 'Each file needs its own name.')
  return data(await store.createUploads(publisher.personId, names))
}

/**
 * Sends the sheet uploaded at `uploadId`: checked by the rules of a VibeApp (its media read from their bytes), under the person's
 * name, a VibeApp that is theirs (or new) with a version above the one online, built on a Template that is online if it names one.
 * It always waits for a moderator. A newer sending of the same VibeApp replaces the one still waiting.
 */
export async function submitApp(store: AppPublishingStore, publisher: Publisher, body: { uploadId?: unknown }, { open }: { open: boolean }, now = new Date()): Promise<Result> {
  const author = await store.authorOfPerson(publisher.personId)
  if (!author) return error(409, 'no_author_name', 'Choose the name you publish under first.')
  if (!open && author.id !== FIRST_PUBLISHER) return error(403, 'apps_not_open', 'VibeApps are not open to everyone yet: Agentivity Labs publishes the first ones.')
  const uploadId = typeof body.uploadId === 'string' ? body.uploadId.trim() : ''
  if (!/^[A-Za-z0-9-]{8,64}$/.test(uploadId)) return error(400, 'invalid_upload', 'Send the files first, then the sheet.')

  const folder = `${publisher.personId}/${uploadId}`
  const files = await store.readSent(folder)
  const sheet = files.get(APP_MANIFEST)
  if (!sheet) return error(404, 'upload_not_found', 'The sheet was not received: send it again.')
  let manifest: Record<string, unknown>
  try {
    manifest = JSON.parse(sheet.toString('utf8'))
  } catch {
    return error(400, 'not_json', `${APP_MANIFEST} is not JSON.`)
  }
  // The name under which it is shown is the person's, whatever the sheet says.
  manifest.author = { id: author.id, name: author.name, ...(author.url ? { url: author.url } : {}) }
  const checked = validateApp(manifest, { readFile: mapReader(files) })
  if (!checked.ok) return error(400, 'app_not_valid', checked.problems.map((p: { message: string }) => p.message).join(' '))

  const slug = String(manifest.id)
  const version = String(manifest.version)
  const listed = await store.appListed(slug)
  const waiting = await store.submissions({ slug, status: 'pending' })
  if ((listed && listed.authorId !== author.id) || waiting.some((s) => s.authorId !== author.id)) {
    return error(409, 'id_taken', `Another author already uses the ID "${slug}" for a VibeApp: give yours another ID.`)
  }
  if (listed && listed.status === 'published' && !newerVersion(version, listed.version)) {
    return error(409, 'version_not_newer', `Version ${listed.version} is already online: give this one a higher version number.`)
  }
  const template = typeof manifest.template === 'string' ? manifest.template : null
  if (template && !(await store.templateOnline(template))) {
    return error(409, 'template_not_online', `The Template "${template}" is not in the catalogue: publish it first, or send the sheet without it.`)
  }

  const links = manifest.links as { code: string; page?: string | null; demo?: string | null }
  const warnings: string[] = checked.warnings.map((w: { message: string }) => w.message)
  for (const [what, url] of [['code', links.code], ['page', links.page], ['demo', links.demo]] as const) {
    if (url && !(await store.linkAnswers(url))) warnings.push(`The ${what} link does not answer: ${url}`)
  }

  for (const older of waiting) {
    await store.updateSubmission(older.id, { status: 'withdrawn', reason: `Replaced by version ${version}.`, reviewedAt: now.toISOString(), reviewedBy: null })
  }
  const submission: AppSubmission = {
    id: uploadId,
    slug,
    version,
    authorId: author.id,
    personId: publisher.personId,
    email: publisher.email,
    workspace: publisher.workspace,
    status: 'pending',
    reason: null,
    folder,
    summary: {
      name: String(manifest.name),
      tagline: typeof manifest.tagline === 'string' ? manifest.tagline : null,
      sdk: String(manifest.sdk),
      codeLicense: String(manifest.codeLicense),
      links: { code: links.code, page: links.page ?? null, demo: links.demo ?? null },
      template,
      media: checked.media.length,
      team: checked.team ? checked.team.count : null,
    },
    warnings,
    submittedAt: now.toISOString(),
    reviewedAt: null,
    reviewedBy: null,
  }
  await store.addSubmission(submission)
  return data(view(submission, listed))
}

/** The person's VibeApps: each one with its version online (if any) and what became of its last sending. */
export async function myApps(store: AppPublishingStore, publisher: Publisher): Promise<Result> {
  const author = await store.authorOfPerson(publisher.personId)
  if (!author) return data([])
  const listed = await store.appsOfAuthor(author.id)
  const sent = await store.submissions({ personId: publisher.personId })
  const slugs = [...new Set([...listed.map((l) => l.slug), ...sent.map((s) => s.slug)])].sort()
  return data(
    slugs.map((slug) => {
      const online = listed.find((l) => l.slug === slug) ?? null
      const last = sent.filter((s) => s.slug === slug).sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))[0] ?? null
      return {
        id: slug,
        name: last?.summary.name ?? online?.name ?? slug,
        online: online ? { version: online.version, status: online.status } : null,
        lastSent: last ? { id: last.id, version: last.version, status: last.status, reason: last.reason, submittedAt: last.submittedAt, reviewedAt: last.reviewedAt } : null,
      }
    }),
  )
}

// ── The moderators (Ops) ──────────────────────────────────────────────────────────────────────────────────────────────────

/** What waits for review (or what was decided), the oldest first, with who sent it and what the links answered. */
export async function appSubmissionsFor(store: AppPublishingStore, status: string | null): Promise<Result> {
  const wanted = (status ?? 'pending') as AppSubmissionStatus
  if (!['pending', 'approved', 'rejected', 'withdrawn'].includes(wanted)) return error(400, 'invalid_status', 'status is pending, approved, rejected or withdrawn.')
  const list = (await store.submissions({ status: wanted })).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))
  return data(await Promise.all(list.map(async (s) => ({ ...view(s, await store.appListed(s.slug)), email: s.email, workspace: s.workspace, authorId: s.authorId, warnings: s.warnings }))))
}

/** What a moderator reads before deciding: the sheet as sent, and each of its files at an address that opens for a while. */
export async function appSubmissionFiles(store: AppPublishingStore, id: string): Promise<Result> {
  const submission = await store.submission(id)
  if (!submission) return error(404, 'submission_not_found', 'There is no such sending.')
  const sent = await store.readSent(submission.folder)
  const sheet = sent.get(APP_MANIFEST)
  let parsed: unknown = null
  try {
    parsed = sheet ? JSON.parse(sheet.toString('utf8')) : null
  } catch {
    parsed = null
  }
  const files = (await store.signedFiles(submission.folder)).filter((f) => f.name !== APP_MANIFEST)
  return data({ sheet: parsed, files })
}

/** Every VibeApp of the catalogue, for moderators: published or withdrawn, by name. */
export async function appCatalogueForModerators(store: AppPublishingStore): Promise<Result> {
  const all = await store.allApps()
  return data(all.sort((a, b) => a.name.localeCompare(b.name)).map((a) => ({ id: a.slug, name: a.name, version: a.version, authorId: a.authorId, status: a.status })))
}

/** Puts a sending in the catalogue: its media where the catalogue serves them, its row under its author's name. */
export async function approveAppSubmission(store: AppPublishingStore, id: string, reviewer: string, now = new Date()): Promise<Result> {
  const submission = await store.submission(id)
  if (!submission) return error(404, 'submission_not_found', 'There is no such sending.')
  if (submission.status !== 'pending') return error(409, 'not_pending', `This sending is ${submission.status}: nothing to decide.`)
  const files = await store.readSent(submission.folder)
  const sheet = files.get(APP_MANIFEST)
  const owner = await store.author(submission.authorId)
  if (!sheet || !owner) return error(409, 'submission_incomplete', 'Its files or its author are gone: it cannot be published.')

  const manifest = JSON.parse(sheet.toString('utf8'))
  manifest.author = { id: owner.author.id, name: owner.author.name, ...(owner.author.url ? { url: owner.author.url } : {}) }
  const checked = validateApp(manifest, { readFile: mapReader(files) })
  if (!checked.ok) return error(409, 'submission_not_valid', checked.problems.map((p: { message: string }) => p.message).join(' '))

  const app = deriveApp(manifest, checked.media, { publicUrlOf: (name: string, version: string) => store.publicUrlOf(name, version), team: checked.team })
  // All at once: a sheet with its team is 30 files and more, one after the other kept the moderator waiting.
  await Promise.all(app.uploads.map((upload) => store.storeMedia(upload.objectName, upload.bytes, upload.mime)))
  const listed = await store.appListed(submission.slug)
  await store.publishApp({ ...app.row, author_id: owner.author.id, published_at: listed ? undefined : now.toISOString() }, app.mediaRows)
  await store.updateSubmission(id, { status: 'approved', reason: null, reviewedAt: now.toISOString(), reviewedBy: reviewer })
  return data(view({ ...submission, status: 'approved', reviewedAt: now.toISOString(), reviewedBy: reviewer }, await store.appListed(submission.slug)))
}

/** Refuses a sending, saying why: its author reads the reason in their workspace. */
export async function rejectAppSubmission(store: AppPublishingStore, id: string, reviewer: string, body: { reason?: unknown }, now = new Date()): Promise<Result> {
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (reason.length < 3 || reason.length > 1000) return error(400, 'reason_required', 'Say why, in 3 to 1000 characters: the author reads it.')
  const submission = await store.submission(id)
  if (!submission) return error(404, 'submission_not_found', 'There is no such sending.')
  if (submission.status !== 'pending') return error(409, 'not_pending', `This sending is ${submission.status}: nothing to decide.`)
  await store.updateSubmission(id, { status: 'rejected', reason, reviewedAt: now.toISOString(), reviewedBy: reviewer })
  return data(view({ ...submission, status: 'rejected', reason, reviewedAt: now.toISOString(), reviewedBy: reviewer }, await store.appListed(submission.slug)))
}

/** Takes any VibeApp out of the catalogue (a moderator's decision). */
export async function withdrawApp(store: AppPublishingStore, slug: string): Promise<Result> {
  if (!(await store.appListed(slug))) return error(404, 'app_not_found', `No VibeApp with the id "${slug}".`)
  await store.setAppStatus(slug, 'withdrawn')
  return data({ id: slug, status: 'withdrawn' })
}

function view(s: AppSubmission, listed: AppListed | null) {
  return {
    id: s.id,
    appId: s.slug,
    version: s.version,
    status: s.status,
    reason: s.reason,
    summary: s.summary,
    online: listed ? { version: listed.version, status: listed.status } : null,
    submittedAt: s.submittedAt,
    reviewedAt: s.reviewedAt,
    reviewedBy: s.reviewedBy,
  }
}
