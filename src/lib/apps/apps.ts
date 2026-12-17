// What the API says about an App, and how a request for Apps is understood. Pure: no database, no framework, so it can be tested
// alone. An App is not a Template: it has its own rows (public.apps, public.app_media) and its own routes (/api/v1/apps). It may name
// the Template it is built on, which is read when the App is shown, never copied.
import { searchExpression } from '../templates.ts'

export const DEFAULT_APP_LIMIT = 24
export const MAX_APP_LIMIT = 100
export const MAX_APP_TAGS_FILTER = 12
export const SDKS = ['react', 'flutter', 'other'] as const

export type Sdk = (typeof SDKS)[number]

/** The columns a list or a detail needs. Never `manifest`: the media come from their own rows. */
export const APP_COLUMNS =
  'id, slug, version, name, tagline, description, tags, language, author:authors(id, name, url, avatar_url, bio), code_url, page_url, demo_url, code_license, sdk, template_slug, published_at, created_at, updated_at, media:app_media(kind, ratio, format, url, alt, bytes, width, height, duration_s, poster_url, sort), team:manifest->team'

export type AppMediaRow = {
  kind: 'cover' | 'promo' | 'screenshot'
  ratio: '16:9' | '1:1' | '9:16' | null
  format: 'mp4' | 'gif' | 'png' | 'jpeg' | 'webp'
  url: string
  alt: string | null
  bytes: number
  width: number | null
  height: number | null
  duration_s: number | null
  poster_url: string | null
  sort: number
}

export type AppRow = {
  id: string
  slug: string
  version: string
  name: string
  tagline: string | null
  description: string
  tags: string[]
  language: string
  author: { id: string; name: string; url: string | null; avatar_url: string | null; bio: string | null }
  code_url: string
  page_url: string | null
  demo_url: string | null
  code_license: string
  sdk: Sdk
  template_slug: string | null
  published_at: string | null
  created_at: string
  updated_at: string
  media: AppMediaRow[]
  /** The team of agents it runs, as published with it (manifest.team); null for an App sent without one. */
  team?: AppTeam | null
}

export type AppTeamMember = { name: string; role: string | null; lead?: boolean; imageUrl: string | null }
export type AppTeam = { count: number; noun: string | null; members: AppTeamMember[] }

/** Its team as a card shows it: how many and how they are called, who leads it (if one does), each member with its portrait. */
export function teamOf(team: AppTeam | null | undefined) {
  if (!team || !Array.isArray(team.members) || team.members.length === 0) return null
  const members = team.members.map((m) => ({ name: m.name, role: m.role ?? null, imageUrl: m.imageUrl ?? null }))
  const lead = team.members.find((m) => m.lead)
  return { count: team.count, noun: team.noun ?? 'agents', lead: lead ? lead.name : null, members }
}

/** The Template an App is built on, as the App's page needs it: enough for a link and a card. */
export type BuiltOn = { id: string; name: string; tagline: string | null; coverUrl: string | null }

export type AppListParams = {
  q?: string
  tags: string[]
  sdk?: Sdk
  author?: string
  template?: string
  limit: number
  offset: number
}

export type AppParseResult = { ok: true; value: AppListParams } | { ok: false; code: string; message: string }

/** Reads and checks the query string of `GET /apps`. A bad value is a readable 400, never silently ignored. */
export function parseAppListParams(searchParams: URLSearchParams): AppParseResult {
  const q = searchParams.get('q')?.trim() || undefined
  const author = searchParams.get('author')?.trim().toLowerCase() || undefined
  const template = searchParams.get('template')?.trim().toLowerCase() || undefined
  const sdkText = searchParams.get('sdk')?.trim().toLowerCase() || undefined
  const tags = [...new Set(searchParams.getAll('tag').flatMap((t) => t.split(',')).map((t) => t.trim().toLowerCase()).filter(Boolean))]

  if (sdkText && !(SDKS as readonly string[]).includes(sdkText)) {
    return { ok: false, code: 'invalid_sdk', message: `sdk must be one of: ${SDKS.join(', ')}` }
  }
  if (tags.length > MAX_APP_TAGS_FILTER) {
    return { ok: false, code: 'too_many_tags', message: `At most ${MAX_APP_TAGS_FILTER} tags can be combined` }
  }

  const limitText = searchParams.get('limit')
  const offsetText = searchParams.get('offset')
  const limit = limitText === null || limitText === '' ? DEFAULT_APP_LIMIT : Number(limitText)
  const offset = offsetText === null || offsetText === '' ? 0 : Number(offsetText)
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_APP_LIMIT) {
    return { ok: false, code: 'invalid_limit', message: `limit must be a whole number from 1 to ${MAX_APP_LIMIT}` }
  }
  if (!Number.isInteger(offset) || offset < 0) {
    return { ok: false, code: 'invalid_offset', message: 'offset must be a whole number, 0 or more' }
  }

  return { ok: true, value: { q, tags, sdk: sdkText as Sdk | undefined, author, template, limit, offset } }
}

/** The minimum of the query builder this API uses, so the filters can be checked without a database. */
export interface AppFilterable<T> {
  eq(column: string, value: unknown): T
  contains(column: string, value: unknown[]): T
  textSearch(column: string, query: string, options: { config: string }): T
}

/** What every list of Apps is limited to, then what the visitor asked for. */
export function applyAppListFilters<T extends AppFilterable<T>>(query: T, params: AppListParams): T {
  let result = query.eq('status', 'published').eq('visibility', 'public')
  if (params.author) result = result.eq('author_id', params.author)
  if (params.sdk) result = result.eq('sdk', params.sdk)
  if (params.template) result = result.eq('template_slug', params.template)
  if (params.tags.length > 0) result = result.contains('tags', params.tags)
  const expression = searchExpression(params.q)
  if (expression) result = result.textSearch('search', expression, { config: 'simple' })
  return result
}

const byOrder = (a: AppMediaRow, b: AppMediaRow) => a.sort - b.sort

/** The media of an App, as a page shows them: the cover, the promo by ratio (its MP4 and its GIF), the screenshots in order. */
export function mediaOf(rows: AppMediaRow[]) {
  const cover = rows.find((m) => m.kind === 'cover')
  const ratios = ['16:9', '1:1', '9:16'] as const
  const promo = ratios
    .map((ratio) => {
      const files = rows.filter((m) => m.kind === 'promo' && m.ratio === ratio)
      if (files.length === 0) return null
      const mp4 = files.find((m) => m.format === 'mp4')
      const gif = files.find((m) => m.format === 'gif')
      const first = mp4 ?? gif!
      return {
        ratio,
        width: first.width,
        height: first.height,
        durationS: mp4?.duration_s ?? null,
        posterUrl: mp4?.poster_url ?? gif?.poster_url ?? null,
        mp4: mp4 ? { url: mp4.url, bytes: mp4.bytes } : null,
        gif: gif ? { url: gif.url, bytes: gif.bytes } : null,
      }
    })
    .filter((p) => p !== null)
  return {
    cover: cover ? { imageUrl: cover.url, alt: cover.alt, width: cover.width, height: cover.height } : null,
    promo,
    screenshots: rows
      .filter((m) => m.kind === 'screenshot')
      .sort(byOrder)
      .map((m) => ({ imageUrl: m.url, alt: m.alt, width: m.width, height: m.height })),
  }
}

/** One App as a card needs it (list item, and the head of the detail). */
export function toAppSummary(row: AppRow) {
  const media = mediaOf(row.media ?? [])
  return {
    id: row.slug,
    version: row.version,
    name: row.name,
    tagline: row.tagline,
    description: row.description,
    tags: row.tags,
    language: row.language,
    author: { id: row.author.id, name: row.author.name, url: row.author.url, avatarUrl: row.author.avatar_url, bio: row.author.bio },
    links: { code: row.code_url, page: row.page_url, demo: row.demo_url },
    codeLicense: row.code_license,
    sdk: row.sdk,
    templateId: row.template_slug,
    cover: media.cover,
    // A card plays the 16:9 promo (else the first there is) when the pointer is on it.
    preview: media.promo.find((p) => p.ratio === '16:9') ?? media.promo[0] ?? null,
    team: teamOf(row.team),
    publishedAt: row.published_at ?? row.created_at,
    updatedAt: row.updated_at,
  }
}

/** The summary plus every media and the Template it is built on (null when it names none, or that Template is not online). */
export function toAppDetail(row: AppRow, builtOn: BuiltOn | null) {
  const { preview: _preview, ...summary } = toAppSummary(row)
  return { ...summary, media: mediaOf(row.media ?? []), template: builtOn }
}
