import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CACHE_CONTROL, respond } from '../src/lib/api.ts'
import { type AppCatalog, getApp, listApps } from '../src/lib/apps/apps-catalog.ts'
import { type AppFilterable, type AppListParams, type AppMediaRow, type AppRow, applyAppListFilters, mediaOf, parseAppListParams } from '../src/lib/apps/apps.ts'

const media = (extra: Partial<AppMediaRow>): AppMediaRow => ({
  kind: 'screenshot',
  ratio: null,
  format: 'png',
  url: 'https://cdn.example/x.png',
  alt: null,
  bytes: 1000,
  width: 780,
  height: 1688,
  duration_s: null,
  poster_url: null,
  sort: 0,
  ...extra,
})

const app = (slug: string, extra: Partial<AppRow> = {}): AppRow => ({
  id: `uuid-${slug}`,
  slug,
  version: '1.0.0',
  name: `App ${slug}`,
  tagline: 'A line',
  description: 'An app built with Agentivity.',
  tags: ['fitness'],
  language: 'en',
  author: { id: 'agentivity-labs', name: 'Agentivity Labs', url: 'https://www.agentivity.io', avatar_url: null, bio: null },
  code_url: 'https://git.example.org/me/app',
  page_url: 'https://app.example.com',
  demo_url: null,
  code_license: 'MIT',
  sdk: 'react',
  template_slug: 'momentum-coaches',
  published_at: '2026-12-11T10:00:00Z',
  created_at: '2026-12-11T10:00:00Z',
  updated_at: '2026-12-11T10:00:00Z',
  media: [
    media({ kind: 'cover', url: 'https://cdn.example/cover.png', alt: 'The app', width: 1200, height: 800 }),
    media({ kind: 'screenshot', url: 'https://cdn.example/b.png', sort: 1 }),
    media({ kind: 'screenshot', url: 'https://cdn.example/a.png', sort: 0 }),
    media({ kind: 'promo', ratio: '9:16', format: 'mp4', url: 'https://cdn.example/v.mp4', width: 1080, height: 1920, duration_s: 20, poster_url: 'https://cdn.example/v.png' }),
    media({ kind: 'promo', ratio: '16:9', format: 'gif', url: 'https://cdn.example/w.gif', width: 1280, height: 720 }),
    media({ kind: 'promo', ratio: '16:9', format: 'mp4', url: 'https://cdn.example/w.mp4', width: 1920, height: 1080, duration_s: 15, poster_url: 'https://cdn.example/w.png' }),
  ],
  ...extra,
})

function fakeCatalog(rows: AppRow[] = [app('momentum'), app('invoice-desk', { template_slug: null, sdk: 'flutter' })], online = new Set(['momentum-coaches'])) {
  const fake: AppCatalog & { lastList?: AppListParams } = {
    async list(params) {
      fake.lastList = params
      return { rows: rows.slice(params.offset, params.offset + params.limit), total: rows.length }
    },
    async get(id) {
      return rows.find((r) => r.slug === id) ?? null
    },
    async builtOn(templateId) {
      return online.has(templateId) ? { id: templateId, name: 'Momentum Coaches', tagline: 'A team of coaches', coverUrl: null } : null
    },
  }
  return fake
}

describe('GET /apps', () => {
  it('lists the Apps as cards: links, licence, SDK, cover and the 16:9 promo to play', async () => {
    const response = respond(await listApps(fakeCatalog(), new URLSearchParams('')))
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), CACHE_CONTROL)
    const body = await response.json()
    assert.equal(body.meta.total, 2)
    const [first] = body.data
    assert.deepEqual(first.links, { code: 'https://git.example.org/me/app', page: 'https://app.example.com', demo: null })
    assert.equal(first.codeLicense, 'MIT')
    assert.equal(first.templateId, 'momentum-coaches')
    assert.equal(first.cover.imageUrl, 'https://cdn.example/cover.png')
    assert.equal(first.preview.ratio, '16:9')
    assert.equal(first.preview.mp4.url, 'https://cdn.example/w.mp4')
    assert.equal(first.preview.gif.url, 'https://cdn.example/w.gif')
  })

  it('understands its filters, and refuses an unknown SDK', () => {
    const parsed = parseAppListParams(new URLSearchParams('sdk=React&tag=fitness,chat&template=momentum-coaches&author=agentivity-labs&q=coach'))
    assert.ok(parsed.ok)
    assert.deepEqual(parsed.value, { q: 'coach', tags: ['fitness', 'chat'], sdk: 'react', author: 'agentivity-labs', template: 'momentum-coaches', limit: 24, offset: 0 })
    const refused = parseAppListParams(new URLSearchParams('sdk=vue'))
    assert.ok(!refused.ok && refused.code === 'invalid_sdk')

    const calls: unknown[][] = []
    type Builder = AppFilterable<Builder>
    const builder: Builder = {
      eq: (...args) => (calls.push(['eq', ...args]), builder),
      contains: (...args) => (calls.push(['contains', ...args]), builder),
      textSearch: (...args) => (calls.push(['textSearch', ...args]), builder),
    }
    applyAppListFilters(builder, parsed.value)
    assert.deepEqual(calls.slice(0, 5), [
      ['eq', 'status', 'published'],
      ['eq', 'visibility', 'public'],
      ['eq', 'author_id', 'agentivity-labs'],
      ['eq', 'sdk', 'react'],
      ['eq', 'template_slug', 'momentum-coaches'],
    ])
  })
})

describe('GET /apps/{id}', () => {
  it('gives every media, the promo by ratio, and the Template it is built on', async () => {
    const body = await respond(await getApp(fakeCatalog(), 'momentum')).json()
    assert.deepEqual(body.data.media.promo.map((p: { ratio: string }) => p.ratio), ['16:9', '9:16'])
    assert.equal(body.data.media.promo[1].gif, null)
    assert.equal(body.data.media.promo[1].posterUrl, 'https://cdn.example/v.png')
    assert.deepEqual(body.data.media.screenshots.map((s: { imageUrl: string }) => s.imageUrl), ['https://cdn.example/a.png', 'https://cdn.example/b.png'])
    assert.deepEqual(body.data.template, { id: 'momentum-coaches', name: 'Momentum Coaches', tagline: 'A team of coaches', coverUrl: null })
    assert.equal(body.data.preview, undefined)
  })

  it('shows an App without its Template when that one is not online, and says when there is no App', async () => {
    const offline = await respond(await getApp(fakeCatalog(undefined, new Set()), 'momentum')).json()
    assert.equal(offline.data.template, null)
    const none = respond(await getApp(fakeCatalog(), 'nope'))
    assert.equal(none.status, 404)
    assert.equal((await none.json()).error.code, 'app_not_found')
  })

  it('needs no promo: an App is shown with its cover until its animation is made', () => {
    const only = mediaOf([media({ kind: 'cover', url: 'https://cdn.example/c.png' })])
    assert.deepEqual(only.promo, [])
    assert.equal(only.cover?.imageUrl, 'https://cdn.example/c.png')
  })
})

describe('the team of an App', () => {
  it('is served on its card: how many, how they are called, who leads it, each member with a portrait; null without one', async () => {
    const team = { count: 13, noun: null, members: [{ name: 'Copilot', role: 'Answers you.', lead: true, imageUrl: 'https://cdn.example/c.png' }, { name: 'Scanner', role: null, imageUrl: null }] }
    const body = (await respond(await getApp(fakeCatalog([app('market-copilot', { team })]), 'market-copilot')).json()) as { data: { team: unknown } }
    assert.deepEqual(body.data.team, {
      count: 13,
      noun: 'agents',
      lead: 'Copilot',
      members: [
        { name: 'Copilot', role: 'Answers you.', imageUrl: 'https://cdn.example/c.png' },
        { name: 'Scanner', role: null, imageUrl: null },
      ],
    })
    const none = (await respond(await listApps(fakeCatalog(), new URLSearchParams(''))).json()) as { data: { team: unknown }[] }
    assert.equal(none.data[0].team, null)
  })
})
