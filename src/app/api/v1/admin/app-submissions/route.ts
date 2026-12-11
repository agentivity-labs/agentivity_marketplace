import { asModerator } from '@/lib/publishing-http'
import { appSubmissionsFor } from '@/lib/apps/app-publishing'
import { appPublishing } from '@/lib/apps/app-publishing-repo'

// GET /api/v1/admin/app-submissions?status=pending — the VibeApp sheets sent, the oldest first, with what their links answered.
export async function GET(request: Request) {
  const status = new URL(request.url).searchParams.get('status')
  return asModerator(request, () => appSubmissionsFor(appPublishing, status))
}
