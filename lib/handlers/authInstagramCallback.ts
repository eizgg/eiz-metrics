/**
 * Callback del OAuth de Instagram: intercambia el code, obtiene el token de larga duración,
 * detecta la cuenta de IG Business de la página de Facebook y la guarda como platform_account.
 */

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { appBaseUrl, verifyState } from '../server/auth.js'
import { createServiceClient } from '../ingest/sync.js'
import { GRAPH_API_VERSION } from '../ingest/instagram.js'
import { exchangeInstagramLongLived } from '../ingest/tokens.js'
import { INSTAGRAM_SCOPES } from './authInstagramStart.js'

const GRAPH = `https://graph.facebook.com/${GRAPH_API_VERSION}`

interface IgAccount {
  id: string
  username: string
}

interface PagesResponse {
  data?: Array<{ id: string; name: string; instagram_business_account?: IgAccount }>
  error?: { message: string }
}

type ServiceClient = ReturnType<typeof createServiceClient>

// La cuenta de IG ya conectada a esta cuenta, si el token nuevo puede leerla
async function cuentaInstagramPrevia(
  supabase: ServiceClient,
  accountId: string,
  token: string
): Promise<{ ig: IgAccount; fbPageId: string | null } | null> {
  const { data } = await supabase
    .from('platform_accounts')
    .select('id, external_id')
    .eq('account_id', accountId)
    .eq('platform', 'instagram')
    .limit(1)
  const previa = (data as Array<{ id: string; external_id: string }> | null)?.[0]
  if (!previa) return null

  const res = await fetch(`${GRAPH}/${previa.external_id}?fields=id,username&access_token=${token}`)
  const cuenta = (await res.json()) as Partial<IgAccount> & { error?: { message: string } }
  if (!cuenta.id || !cuenta.username) return null

  const { data: cred } = await supabase.from('platform_credentials').select('extra').eq('platform_account_id', previa.id).maybeSingle()
  const extra = (cred as { extra: Record<string, string> | null } | null)?.extra ?? null
  return { ig: { id: cuenta.id, username: cuenta.username }, fbPageId: extra?.fb_page_id ?? null }
}

export async function authInstagramCallback(req: VercelRequest, res: VercelResponse) {
  const base = appBaseUrl(req)
  const fail = (reason: string) => res.redirect(302, `${base}/?connect_error=${encodeURIComponent(reason)}`)

  try {
    const code = typeof req.query.code === 'string' ? req.query.code : null
    const state = typeof req.query.state === 'string' ? verifyState(req.query.state) : null
    if (!code || !state) return fail('state o code inválido')

    const redirectUri = `${base}/api/auth/instagram/callback`
    const tokenRes = await fetch(
      `${GRAPH}/oauth/access_token?client_id=${process.env.META_APP_ID}&client_secret=${process.env.META_APP_SECRET}&redirect_uri=${encodeURIComponent(redirectUri)}&code=${code}`
    )
    const short = (await tokenRes.json()) as { access_token?: string; error?: { message: string } }
    if (!short.access_token) return fail(short.error?.message ?? 'no se pudo obtener el token')

    const long = await exchangeInstagramLongLived(short.access_token)

    const supabase = createServiceClient()

    const pagesRes = await fetch(`${GRAPH}/me/accounts?fields=id,name,instagram_business_account{id,username}&access_token=${long.token}`)
    const pages = (await pagesRes.json()) as PagesResponse
    const page = pages.data?.find((p) => p.instagram_business_account)
    let ig = page?.instagram_business_account ?? null
    let fbPageId = page?.id ?? null

    // Respaldo para reconectar: si /me/accounts no trae la página (pasa con páginas de un portfolio comercial
    // o cuando el permiso no incluyó la página), se prueba el token nuevo contra la cuenta de IG que esta cuenta ya tenía
    if (!ig) {
      const previa = await cuentaInstagramPrevia(supabase, state.accountId, long.token)
      if (previa) {
        ig = previa.ig
        fbPageId = previa.fbPageId
      }
    }
    if (!ig) {
      const detalle = pages.error ? ` (Meta: ${pages.error.message})` : ''
      return fail(`No encontramos una cuenta de Instagram Business vinculada a tus páginas${detalle}. Al conectar, tocá "Editar acceso" y elegí la página y la cuenta de Instagram.`)
    }

    const { data: pa, error } = await supabase
      .from('platform_accounts')
      .upsert(
        { account_id: state.accountId, platform: 'instagram', handle: ig.username, external_id: ig.id, status: 'active', last_error: null },
        { onConflict: 'platform,external_id' }
      )
      .select('id')
      .single()
    if (error || !pa) return fail(error?.message ?? 'no se pudo guardar la cuenta')

    await supabase.from('platform_credentials').upsert(
      {
        platform_account_id: pa.id,
        access_token: long.token,
        expires_at: long.expiresAt,
        scopes: INSTAGRAM_SCOPES,
        extra: fbPageId ? { fb_page_id: fbPageId } : {},
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'platform_account_id' }
    )
    return res.redirect(302, `${base}/?connected=instagram`)
  } catch (err) {
    return fail((err as Error).message)
  }
}
