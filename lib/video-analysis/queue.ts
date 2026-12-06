// Cola de análisis (tabla analysis_jobs). Encolado desde el cron; el worker consume con claim_analysis_job().

import type { SupabaseClient } from '@supabase/supabase-js'

export interface QueueSummary {
  queued: number
  skipped: number
}

export interface QueueCandidate {
  id: string
  url: string | null
  platform: string
  published_at: string | null
}

// Plataformas que se analizan. EIZ sube el mismo video a las 3 redes: analizar una sola alcanza y no se paga 3 veces.
// Configurable con ANALYSIS_PLATFORMS (lista separada por comas). TikTok nunca se encola solo (requiere subir el archivo).
export const DEFAULT_ANALYSIS_PLATFORMS = ['instagram']

export function analysisPlatforms(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const list = (env.ANALYSIS_PLATFORMS ?? '').split(',').map((p) => p.trim().toLowerCase()).filter(Boolean)
  return new Set(list.length > 0 ? list : DEFAULT_ANALYSIS_PLATFORMS)
}

// Errores de la cuenta, no del video: reintentar no sirve hasta que se arreglen afuera, así que no gastan los
// intentos del job ni dejan el video afuera de la cola para siempre (pasó el 30/11/2026: sin créditos, cada corrida
// quemaba 5 videos). Hay dos alcances:
// - 'anthropic' (sin créditos, API key inválida): falla compartida por todos los jobs, el worker corta la corrida.
// - 'instagram' (token vencido o sin credenciales): afecta solo a esa cuenta. Cortar la corrida trababa la cola
//   entera (el job vuelve primero por prioridad y cada corrida moría en él), así que el job queda en pausa y el
//   worker sigue con los demás.
const ACCOUNT_ERROR_PATTERNS: Array<{ scope: AccountErrorScope; pattern: RegExp }> = [
  { scope: 'anthropic', pattern: /credit balance is too low/i },
  { scope: 'anthropic', pattern: /authentication_error|invalid x-api-key|ANTHROPIC_API_KEY no configurada/i },
  { scope: 'instagram', pattern: /Error validating access token|Sin credenciales de Instagram/i },
]

export type AccountErrorScope = 'anthropic' | 'instagram'

export function accountErrorScope(message: string | null | undefined): AccountErrorScope | null {
  if (!message) return null
  return ACCOUNT_ERROR_PATTERNS.find((p) => p.pattern.test(message))?.scope ?? null
}

export function isAccountError(message: string | null | undefined): boolean {
  return accountErrorScope(message) !== null
}

export const MAX_JOB_ATTEMPTS = 3

// 'account': error global (Anthropic), el job vuelve a la cola y el worker corta la corrida.
// 'paused': error de la cuenta de Instagram, el job queda 'failed' sin gastar el intento (el cron lo revive) y el
//   worker sigue con el resto.
export type JobErrorOutcome = 'account' | 'paused' | 'retry' | 'failed'

/**
 * Registra el error de un job que el worker ya reclamó. `attempts` es el valor que devolvió claim_analysis_job()
 * (ya incluye este intento): no se vuelve a leer de la tabla para que una lectura fallida no pase por último intento.
 * Si la escritura falla, tira: el worker no informa un resultado que no quedó guardado.
 */
export async function recordJobError(
  supabase: SupabaseClient,
  job: { id: string; attempts: number },
  message: string,
  now: Date = new Date(),
): Promise<JobErrorOutcome> {
  const scope = accountErrorScope(message)
  const notSpent = Math.max(0, job.attempts - 1)
  let patch: Record<string, unknown>
  let outcome: JobErrorOutcome
  if (scope === 'anthropic') {
    patch = { status: 'queued', attempts: notSpent, error: message, finished_at: null }
    outcome = 'account'
  } else if (scope === 'instagram') {
    patch = { status: 'failed', attempts: notSpent, error: message, finished_at: now.toISOString() }
    outcome = 'paused'
  } else {
    const failed = job.attempts >= MAX_JOB_ATTEMPTS
    patch = { status: failed ? 'failed' : 'queued', error: message, finished_at: failed ? now.toISOString() : null }
    outcome = failed ? 'failed' : 'retry'
  }
  const { error } = await supabase.from('analysis_jobs').update(patch).eq('id', job.id)
  if (error) throw new Error(`analysis_jobs (job ${job.id}): ${error.message}`)
  return outcome
}

// Ventana de "reciente": lo publicado en estos días se analiza antes que el backlog de virales viejos
export const RECENT_WINDOW_DAYS = 30

/**
 * Orden de la cola: primero lo publicado en los últimos RECENT_WINDOW_DAYS (más nuevo primero),
 * después el resto por views. Antes era solo por views y los videos nuevos no entraban nunca
 * porque siempre había virales viejos sin analizar adelante.
 */
export function prioritizeCandidates(
  videos: QueueCandidate[],
  views: Map<string, number>,
  now: Date = new Date(),
): QueueCandidate[] {
  const cutoff = now.getTime() - RECENT_WINDOW_DAYS * 86_400_000
  const time = (v: QueueCandidate) => (v.published_at ? Date.parse(v.published_at) : Number.NaN)
  const isRecent = (v: QueueCandidate) => {
    const t = time(v)
    return Number.isFinite(t) && t >= cutoff
  }
  const recent = videos.filter(isRecent).sort((a, b) => time(b) - time(a))
  const older = videos.filter((v) => !isRecent(v)).sort((a, b) => (views.get(b.id) ?? 0) - (views.get(a.id) ?? 0))
  return [...recent, ...older]
}

// Encola los videos que todavía no fueron analizados ni tienen job pendiente (recientes primero).
// Los jobs en cola de plataformas excluidas se borran (nunca corrieron): si después se habilita esa
// plataforma, los videos se vuelven a encolar. Marcarlos 'failed' los dejaba afuera para siempre.
// Los jobs 'failed' por un error de la cuenta (isAccountError) se reviven con los intentos en cero: el video no
// tenía nada malo. Los 'failed' por el video (sin archivo, ffmpeg…) no se tocan.
export async function enqueueUnanalyzed(
  supabase: SupabaseClient,
  accountId: string,
  limit = 10,
  now: Date = new Date(),
  platforms: Set<string> = analysisPlatforms(),
): Promise<QueueSummary> {
  const { data: pas } = await supabase.from('platform_accounts').select('id').eq('account_id', accountId)
  const paIds = ((pas ?? []) as Array<{ id: string }>).map((p) => p.id)
  if (paIds.length === 0) return { queued: 0, skipped: 0 }

  const { data: vids, error } = await supabase.from('videos').select('id, url, platform, published_at').in('platform_account_id', paIds)
  if (error) throw new Error(`videos: ${error.message}`)
  const videos = (vids ?? []) as QueueCandidate[]
  if (videos.length === 0) return { queued: 0, skipped: 0 }
  const ids = videos.map((v) => v.id)

  const excludedIds = videos.filter((v) => !platforms.has(v.platform)).map((v) => v.id)
  if (excludedIds.length > 0) {
    await supabase.from('analysis_jobs').delete().eq('status', 'queued').in('video_id', excludedIds)
  }

  const [{ data: analyzed }, { data: jobs }, { data: latest }] = await Promise.all([
    supabase.from('video_content').select('video_id, analyzed_at, manual_override').in('video_id', ids),
    supabase.from('analysis_jobs').select('id, video_id, status, error').in('video_id', ids).in('status', ['queued', 'running', 'failed']),
    supabase.from('latest_video_metrics').select('video_id, views').in('video_id', ids),
  ])
  const done = new Set(((analyzed ?? []) as Array<{ video_id: string; analyzed_at: string | null; manual_override: boolean | null }>).filter((r) => r.analyzed_at || r.manual_override).map((r) => r.video_id))
  const jobRows = (jobs ?? []) as Array<{ id: string; video_id: string; status: string; error: string | null }>
  const revivable = (j: { status: string; error: string | null }) => j.status === 'failed' && isAccountError(j.error)
  const pending = new Set(jobRows.filter((j) => !revivable(j)).map((j) => j.video_id))
  const failedByAccount = new Map(jobRows.filter(revivable).map((j) => [j.video_id, j]))
  const views = new Map(((latest ?? []) as Array<{ video_id: string; views: number }>).map((m) => [m.video_id, m.views]))

  const eligible = videos
    // TikTok requiere que el usuario suba el archivo: no se encola solo
    .filter((v) => platforms.has(v.platform) && v.platform !== 'tiktok' && !done.has(v.id) && !pending.has(v.id))
  const candidates = prioritizeCandidates(eligible, views, now).slice(0, limit)

  const revive = candidates.flatMap((v) => failedByAccount.get(v.id) ?? [])
  const fresh = candidates.filter((v) => !failedByAccount.has(v.id))
  let revived = 0
  for (const job of revive) {
    // Solo si la fila sigue como se leyó: entre la lectura y esta escritura otra corrida pudo reencolarlo y un
    // worker reclamarlo. Sin esta condición se volvía a 'queued' con los intentos en cero y corría dos veces.
    const { data: updated, error: reviveErr } = await supabase
      .from('analysis_jobs')
      .update({ status: 'queued', attempts: 0, finished_at: null })
      .eq('id', job.id)
      .eq('status', 'failed')
      .eq('error', job.error)
      .select('id')
    if (reviveErr) throw new Error(`analysis_jobs: ${reviveErr.message}`)
    revived += (updated ?? []).length
  }
  if (fresh.length > 0) {
    const { error: insertErr } = await supabase.from('analysis_jobs').insert(fresh.map((v) => ({ video_id: v.id, source_url: v.url })))
    if (insertErr) throw new Error(`analysis_jobs: ${insertErr.message}`)
  }
  const queued = revived + fresh.length
  return { queued, skipped: videos.length - queued }
}
