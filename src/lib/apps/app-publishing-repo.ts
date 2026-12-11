// The sending of VibeApps as Supabase holds it (agentivity_marketplace_content/migrations/2026-12-apps.sql). Server-only: the
// service_role key (supabase.ts). The files sent wait in the private bucket app-submissions; the media go to app-media.
import { randomUUID } from 'node:crypto'
import { publishing } from '../publishing-repo.ts'
import { supabase } from '../supabase.ts'
import type { AppListed, AppPublishingStore, AppSubmission } from './app-publishing.ts'

const SENT = 'app-submissions'
const MEDIA = 'app-media'

type Row = {
  id: string
  slug: string
  version: string
  author_id: string
  person_id: string
  email: string
  workspace: string | null
  status: AppSubmission['status']
  reason: string | null
  folder: string
  summary: AppSubmission['summary']
  warnings: string[]
  submitted_at: string
  reviewed_at: string | null
  reviewed_by: string | null
}

const toSubmission = (r: Row): AppSubmission => ({
  id: r.id,
  slug: r.slug,
  version: r.version,
  authorId: r.author_id,
  personId: r.person_id,
  email: r.email,
  workspace: r.workspace,
  status: r.status,
  reason: r.reason,
  folder: r.folder,
  summary: r.summary,
  warnings: r.warnings ?? [],
  submittedAt: r.submitted_at,
  reviewedAt: r.reviewed_at,
  reviewedBy: r.reviewed_by,
})

function check<T>(result: { data: T; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message)
  return result.data
}

const toListed = (r: { slug: string; version: string; name: string; author_id: string; status: string }): AppListed => ({
  slug: r.slug,
  version: r.version,
  name: r.name,
  authorId: r.author_id,
  status: r.status === 'withdrawn' ? 'withdrawn' : 'published',
})

export const appPublishing: AppPublishingStore = {
  // The authors are those of the Templates: a person publishes under one name, whatever they publish.
  authorOfPerson: (personId) => publishing.authorOfPerson(personId),
  author: (id) => publishing.author(id),

  async appListed(slug) {
    const row = check(await supabase.from('apps').select('slug, version, name, author_id, status').eq('slug', slug).maybeSingle())
    return row ? toListed(row) : null
  },

  async appsOfAuthor(authorId) {
    const rows = check(await supabase.from('apps').select('slug, version, name, author_id, status').eq('author_id', authorId))
    return (rows ?? []).map(toListed)
  },

  async templateOnline(slug) {
    const row = check(await supabase.from('templates').select('slug').eq('slug', slug).eq('status', 'published').eq('visibility', 'public').maybeSingle())
    return row !== null
  },

  async submission(id) {
    const row = check(await supabase.from('app_submissions').select('*').eq('id', id).maybeSingle())
    return row ? toSubmission(row as Row) : null
  },

  async submissions(filter) {
    let query = supabase.from('app_submissions').select('*')
    if (filter.slug) query = query.eq('slug', filter.slug)
    if (filter.personId) query = query.eq('person_id', filter.personId)
    if (filter.status) query = query.eq('status', filter.status)
    return ((check(await query) ?? []) as Row[]).map(toSubmission)
  },

  async addSubmission(s) {
    check(
      await supabase.from('app_submissions').insert({
        id: s.id,
        slug: s.slug,
        version: s.version,
        author_id: s.authorId,
        person_id: s.personId,
        email: s.email,
        workspace: s.workspace,
        status: s.status,
        reason: s.reason,
        folder: s.folder,
        summary: s.summary,
        warnings: s.warnings,
        submitted_at: s.submittedAt,
      }),
    )
  },

  async updateSubmission(id, patch) {
    check(
      await supabase
        .from('app_submissions')
        .update({
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.reason !== undefined ? { reason: patch.reason } : {}),
          ...(patch.reviewedAt !== undefined ? { reviewed_at: patch.reviewedAt } : {}),
          ...(patch.reviewedBy !== undefined ? { reviewed_by: patch.reviewedBy } : {}),
        })
        .eq('id', id),
    )
  },

  async createUploads(personId, names) {
    const uploadId = randomUUID()
    const folder = `${personId}/${uploadId}`
    const uploads = []
    for (const name of names) {
      const signed = check(await supabase.storage.from(SENT).createSignedUploadUrl(`${folder}/${name}`))
      if (!signed) throw new Error('The storage gave no address to send the file to.')
      uploads.push({ name, uploadUrl: signed.signedUrl })
    }
    return { uploadId, folder, uploads }
  },

  async readSent(folder) {
    const files = new Map<string, Buffer>()
    const listed = check(await supabase.storage.from(SENT).list(folder, { limit: 100 })) ?? []
    for (const entry of listed) {
      const { data, error } = await supabase.storage.from(SENT).download(`${folder}/${entry.name}`)
      if (!error && data) files.set(entry.name, Buffer.from(await data.arrayBuffer()))
    }
    return files
  },

  async signedFiles(folder) {
    const listed = check(await supabase.storage.from(SENT).list(folder, { limit: 100 })) ?? []
    const files = []
    for (const entry of listed) {
      const signed = check(await supabase.storage.from(SENT).createSignedUrl(`${folder}/${entry.name}`, 15 * 60))
      if (signed) files.push({ name: entry.name, url: signed.signedUrl, bytes: Number(entry.metadata?.size ?? 0) })
    }
    return files
  },

  async allApps() {
    const rows = check(await supabase.from('apps').select('slug, version, name, author_id, status'))
    return (rows ?? []).map(toListed)
  },

  async storeMedia(objectName, bytes, mime) {
    check(await supabase.storage.from(MEDIA).upload(objectName, bytes, { contentType: mime, upsert: true, cacheControl: '31536000' }))
  },

  publicUrlOf(objectName, version) {
    return `${supabase.storage.from(MEDIA).getPublicUrl(objectName).data.publicUrl}?v=${version}`
  },

  async publishApp(row, media) {
    const clean = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined))
    const written = check(await supabase.from('apps').upsert(clean, { onConflict: 'slug' }).select('id').single()) as { id: string }
    check(await supabase.from('app_media').delete().eq('app_id', written.id))
    if (media.length > 0) check(await supabase.from('app_media').insert(media.map((m) => ({ ...m, app_id: written.id }))))
  },

  async setAppStatus(slug, status) {
    check(await supabase.from('apps').update({ status }).eq('slug', slug))
  },

  async linkAnswers(url) {
    try {
      const response = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(8000) })
      // Some sites refuse HEAD: a GET says whether the page is there.
      if (response.status === 405 || response.status === 403) {
        const again = await fetch(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(8000) })
        return again.ok
      }
      return response.ok
    } catch {
      return false
    }
  },
}
