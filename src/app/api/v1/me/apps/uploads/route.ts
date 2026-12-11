import { asPerson, bodyOf } from '@/lib/publishing-http'
import { startAppUpload } from '@/lib/apps/app-publishing'
import { appPublishing } from '@/lib/apps/app-publishing-repo'

// POST /api/v1/me/apps/uploads — { files: ["agentivity.app.json", "cover.png", …] }: where the workspace PUTs the sheet of a VibeApp
// and each media file, straight to the storage; then POST /api/v1/me/apps { uploadId } sends it.
export async function POST(request: Request) {
  const body = await bodyOf(request)
  return asPerson(request, (publisher) => startAppUpload(appPublishing, publisher, body))
}
