// The Apps as Supabase holds them (public.apps and public.app_media). Server-only: it uses the service_role key (see supabase.ts).
import { supabase } from '../supabase.ts'
import type { AppCatalog } from './apps-catalog.ts'
import { APP_COLUMNS, type AppRow, applyAppListFilters } from './apps.ts'

export const appCatalog: AppCatalog = {
  async list(params) {
    const query = applyAppListFilters(
      supabase.from('apps').select(APP_COLUMNS, { count: 'exact' }).order('published_at', { ascending: false }).range(params.offset, params.offset + params.limit - 1),
      params,
    )
    const { data, error, count } = await query
    if (error) throw new Error(error.message)
    return { rows: (data ?? []) as unknown as AppRow[], total: count ?? 0 }
  },

  async get(id) {
    const { data, error } = await supabase.from('apps').select(APP_COLUMNS).eq('slug', id).eq('status', 'published').eq('visibility', 'public').maybeSingle()
    if (error) throw new Error(error.message)
    return (data as unknown as AppRow | null) ?? null
  },

  async builtOn(templateId) {
    const { data, error } = await supabase
      .from('templates')
      .select('slug, name, tagline, cover_url')
      .eq('slug', templateId)
      .eq('status', 'published')
      .eq('visibility', 'public')
      .maybeSingle()
    if (error) throw new Error(error.message)
    return data ? { id: data.slug, name: data.name, tagline: data.tagline, coverUrl: data.cover_url } : null
  },
}
