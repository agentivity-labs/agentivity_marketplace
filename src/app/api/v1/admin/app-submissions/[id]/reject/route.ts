import { asModerator, bodyOf } from '@/lib/publishing-http'
import { rejectAppSubmission } from '@/lib/apps/app-publishing'
import { appPublishing } from '@/lib/apps/app-publishing-repo'

interface Params {
  params: Promise<{ id: string }>
}

// POST /api/v1/admin/app-submissions/{id}/reject — { reason }: refuses it; its author reads why in their workspace.
export async function POST(request: Request, { params }: Params) {
  const { id } = await params
  const body = await bodyOf(request)
  return asModerator(request, (reviewer) => rejectAppSubmission(appPublishing, id, reviewer, body))
}
