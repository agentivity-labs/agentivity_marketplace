import { asModerator } from '@/lib/publishing-http'
import { appCatalogueForModerators } from '@/lib/apps/app-publishing'
import { appPublishing } from '@/lib/apps/app-publishing-repo'

// GET /api/v1/admin/apps — every VibeApp of the catalogue, published or withdrawn, by name.
export async function GET(request: Request) {
  return asModerator(request, () => appCatalogueForModerators(appPublishing))
}
