import { apiError, preflight, respond } from '@/lib/api'
import { getApp } from '@/lib/apps/apps-catalog'
import { appCatalog } from '@/lib/apps/apps-repo'

interface Params {
  params: Promise<{ id: string }>
}

// GET /api/v1/apps/{id} — one App: its links, licence and SDK, every media (cover, promo by ratio as MP4 and GIF, screenshots) and the
// Template it is built on when that one is online.
export async function GET(_request: Request, { params }: Params) {
  const { id } = await params
  try {
    return respond(await getApp(appCatalog, id))
  } catch (error) {
    return apiError('query_failed', error instanceof Error ? error.message : 'The Apps could not be read', 500)
  }
}

export const OPTIONS = preflight
