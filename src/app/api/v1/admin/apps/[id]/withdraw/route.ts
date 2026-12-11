import { asModerator } from '@/lib/publishing-http'
import { withdrawApp } from '@/lib/apps/app-publishing'
import { appPublishing } from '@/lib/apps/app-publishing-repo'

interface Params {
  params: Promise<{ id: string }>
}

// POST /api/v1/admin/apps/{id}/withdraw — takes a VibeApp out of the catalogue.
export async function POST(request: Request, { params }: Params) {
  const { id } = await params
  return asModerator(request, () => withdrawApp(appPublishing, id))
}
