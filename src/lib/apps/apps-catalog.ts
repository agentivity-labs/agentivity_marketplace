// The reads of the Apps, written against a small interface so they can be tested without Supabase. Each one answers with a plain
// result; the route turns it into an HTTP response (respond, in api.ts).
import type { Result } from '../catalog.ts'
import { type AppListParams, type AppRow, type BuiltOn, parseAppListParams, toAppDetail, toAppSummary } from './apps.ts'

export interface AppCatalog {
  /** The Apps of a page, and how many match in all. */
  list(params: AppListParams): Promise<{ rows: AppRow[]; total: number }>
  /** One published App; null when there is none. */
  get(id: string): Promise<AppRow | null>
  /** The published Template an App is built on, as its page needs it; null when it is not online. */
  builtOn(templateId: string): Promise<BuiltOn | null>
}

const notFound = (id: string): Result => ({ kind: 'error', status: 404, code: 'app_not_found', message: `No App with the id "${id}"` })

export async function listApps(catalog: AppCatalog, searchParams: URLSearchParams): Promise<Result> {
  const parsed = parseAppListParams(searchParams)
  if (!parsed.ok) return { kind: 'error', status: 400, code: parsed.code, message: parsed.message }
  const { rows, total } = await catalog.list(parsed.value)
  return { kind: 'data', data: rows.map(toAppSummary), meta: { total, limit: parsed.value.limit, offset: parsed.value.offset } }
}

export async function getApp(catalog: AppCatalog, id: string): Promise<Result> {
  const row = await catalog.get(id)
  if (!row) return notFound(id)
  const builtOn = row.template_slug ? await catalog.builtOn(row.template_slug) : null
  return { kind: 'data', data: toAppDetail(row, builtOn) }
}
