import { asModerator } from '@/lib/publishing-http'
import { appSubmissionFiles } from '@/lib/apps/app-publishing'
import { appPublishing } from '@/lib/apps/app-publishing-repo'

interface Params {
  params: Promise<{ id: string }>
}

// GET /api/v1/admin/app-submissions/{id}/files — the sheet as sent, and each media file at an address that opens for 15 minutes.
export async function GET(request: Request, { params }: Params) {
  const { id } = await params
  return asModerator(request, () => appSubmissionFiles(appPublishing, id))
}
