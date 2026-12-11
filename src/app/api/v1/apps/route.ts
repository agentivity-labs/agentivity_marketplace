import { NextRequest } from 'next/server'
import { apiError, preflight, respond } from '@/lib/api'
import { listApps } from '@/lib/apps/apps-catalog'
import { appCatalog } from '@/lib/apps/apps-repo'

// GET /api/v1/apps?q=&tag=&sdk=&author=&template=&limit=&offset=
// The Apps built with Agentivity (not Templates: they have their own code and page), newest first, each with its cover and the promo a
// card plays. `tag` can be repeated (all must match); `template` lists the Apps built on a Template.
export async function GET(request: NextRequest) {
  try {
    return respond(await listApps(appCatalog, request.nextUrl.searchParams))
  } catch (error) {
    return apiError('query_failed', error instanceof Error ? error.message : 'The Apps could not be read', 500)
  }
}

export const OPTIONS = preflight
