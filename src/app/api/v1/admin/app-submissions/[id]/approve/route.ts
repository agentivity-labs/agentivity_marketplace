import { asModerator } from '@/lib/publishing-http'
import { approveAppSubmission } from '@/lib/apps/app-publishing'
import { appPublishing } from '@/lib/apps/app-publishing-repo'

// Copying a sheet's media where they are served can take a while: the default 10 s cut it short.
export const maxDuration = 60

interface Params {
  params: Promise<{ id: string }>
}

// POST /api/v1/admin/app-submissions/{id}/approve — puts the VibeApp in the catalogue, its media where they are served.
export async function POST(request: Request, { params }: Params) {
  const { id } = await params
  return asModerator(request, (reviewer) => approveAppSubmission(appPublishing, id, reviewer))
}
