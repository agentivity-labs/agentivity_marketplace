import { asPerson, bodyOf } from '@/lib/publishing-http'
import { myApps, submitApp } from '@/lib/apps/app-publishing'
import { appPublishing } from '@/lib/apps/app-publishing-repo'

// GET /api/v1/me/apps — the person's VibeApps: the version online, and what became of the last one sent (reason if refused).
export async function GET(request: Request) {
  return asPerson(request, (publisher) => myApps(appPublishing, publisher))
}

// POST /api/v1/me/apps — { uploadId }: sends the sheet uploaded there. It always waits for a moderator. Until APPS_OPEN=1, only
// Agentivity Labs may send one.
export async function POST(request: Request) {
  const body = await bodyOf(request)
  return asPerson(request, (publisher) => submitApp(appPublishing, publisher, body, { open: process.env.APPS_OPEN === '1' }))
}
