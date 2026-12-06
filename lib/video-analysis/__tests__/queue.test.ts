import { describe, expect, it } from 'vitest'
import { FakeDb } from '../../ingest/__tests__/fakeSupabase.js'
import { accountErrorScope, analysisPlatforms, enqueueUnanalyzed, isAccountError, prioritizeCandidates, recordJobError } from '../queue.js'
import type { QueueCandidate } from '../queue.js'

const NOW = new Date('2026-11-22T12:00:00Z')

function video(id: string, published_at: string | null): QueueCandidate {
  return { id, url: `https://example.com/${id}`, platform: 'instagram', published_at }
}

describe('prioritizeCandidates', () => {
  it('pone primero lo reciente (más nuevo primero) aunque tenga menos views', () => {
    const videos = [
      video('viral-viejo', '2026-01-19T22:00:00Z'),
      video('nuevo', '2026-11-19T20:00:00Z'),
      video('del-mes', '2026-11-03T20:00:00Z'),
    ]
    const views = new Map([['viral-viejo', 1_000_000], ['nuevo', 3_000], ['del-mes', 35_000]])
    expect(prioritizeCandidates(videos, views, NOW).map((v) => v.id)).toEqual(['nuevo', 'del-mes', 'viral-viejo'])
  })

  it('el backlog viejo se ordena por views', () => {
    const videos = [video('a', '2026-03-01T00:00:00Z'), video('b', '2026-02-01T00:00:00Z'), video('c', null)]
    const views = new Map([['a', 10], ['b', 500], ['c', 50]])
    expect(prioritizeCandidates(videos, views, NOW).map((v) => v.id)).toEqual(['b', 'c', 'a'])
  })
})

describe('analysisPlatforms', () => {
  it('por defecto analiza solo Instagram', () => {
    expect([...analysisPlatforms({})]).toEqual(['instagram'])
    expect([...analysisPlatforms({ ANALYSIS_PLATFORMS: '' })]).toEqual(['instagram'])
  })

  it('se puede configurar por env', () => {
    expect([...analysisPlatforms({ ANALYSIS_PLATFORMS: 'instagram, YouTube' })]).toEqual(['instagram', 'youtube'])
  })
})

describe('enqueueUnanalyzed', () => {
  it('encola solo Instagram (recientes primero) y saca de la cola los jobs de otras plataformas', async () => {
    const db = new FakeDb()
    db.rows('platform_accounts').push({ id: 'pa-ig', account_id: 'acc' }, { id: 'pa-yt', account_id: 'acc' }, { id: 'pa-tt', account_id: 'acc' })
    db.rows('videos').push(
      { id: 'ig-viejo', url: 'u1', platform: 'instagram', published_at: '2026-01-19T22:00:00Z', platform_account_id: 'pa-ig' },
      { id: 'ig-nuevo', url: 'u2', platform: 'instagram', published_at: '2026-11-19T20:00:00Z', platform_account_id: 'pa-ig' },
      { id: 'yt-nuevo', url: 'u3', platform: 'youtube', published_at: '2026-11-19T20:00:00Z', platform_account_id: 'pa-yt' },
      { id: 'tt-nuevo', url: 'u4', platform: 'tiktok', published_at: '2026-11-19T20:00:00Z', platform_account_id: 'pa-tt' },
    )
    db.rows('latest_video_metrics').push({ video_id: 'ig-viejo', views: 1_000_000 }, { video_id: 'ig-nuevo', views: 3_000 })
    db.rows('analysis_jobs').push({ id: 'j-yt-viejo', video_id: 'yt-nuevo', status: 'queued' })

    const out = await enqueueUnanalyzed(db.client(), 'acc', 10, NOW, new Set(['instagram']))

    const jobs = db.rows('analysis_jobs')
    expect(out.queued).toBe(2)
    expect(jobs.map((j) => j.video_id)).toEqual(['ig-nuevo', 'ig-viejo'])
  })

  it('si después se habilita la plataforma, sus videos se vuelven a encolar', async () => {
    const db = new FakeDb()
    db.rows('platform_accounts').push({ id: 'pa-yt', account_id: 'acc' })
    db.rows('videos').push({ id: 'yt-nuevo', url: 'u3', platform: 'youtube', published_at: '2026-11-19T20:00:00Z', platform_account_id: 'pa-yt' })
    db.rows('analysis_jobs').push({ id: 'j-yt', video_id: 'yt-nuevo', status: 'queued' })

    await enqueueUnanalyzed(db.client(), 'acc', 10, NOW, new Set(['instagram']))
    expect(db.rows('analysis_jobs')).toHaveLength(0)

    const out = await enqueueUnanalyzed(db.client(), 'acc', 10, NOW, new Set(['instagram', 'youtube']))
    expect(out.queued).toBe(1)
    expect(db.rows('analysis_jobs').map((j) => j.video_id)).toEqual(['yt-nuevo'])
  })
})

const SIN_CREDITOS = 'Anthropic API: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}'
const TOKEN_IG = 'Graph API: Error validating access token: Sessions for the user are not allowed because the user is not a confirmed user.'
const SIN_ARCHIVO = 'Instagram no devolvió media_url para el reel. No hay copia del video en TikTok ni YouTube'

describe('isAccountError', () => {
  it('reconoce errores de la cuenta (créditos, API key, token de Instagram) y no los del video', () => {
    expect(isAccountError(SIN_CREDITOS)).toBe(true)
    expect(isAccountError(TOKEN_IG)).toBe(true)
    expect(isAccountError('Anthropic API: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}')).toBe(true)
    expect(isAccountError(SIN_ARCHIVO)).toBe(false)
    expect(isAccountError('ffprobe no pudo leer la duración')).toBe(false)
    expect(isAccountError(null)).toBe(false)
  })

  it('separa los errores globales (Anthropic) de los de una cuenta de Instagram', () => {
    expect(accountErrorScope(SIN_CREDITOS)).toBe('anthropic')
    expect(accountErrorScope(TOKEN_IG)).toBe('instagram')
    expect(accountErrorScope('Sin credenciales de Instagram para resolver media_url')).toBe('instagram')
    expect(accountErrorScope(SIN_ARCHIVO)).toBeNull()
  })
})

describe('recordJobError', () => {
  it('sin créditos de Anthropic el job vuelve a la cola sin gastar el intento', async () => {
    const db = new FakeDb()
    db.rows('analysis_jobs').push({ id: 'j', video_id: 'v', status: 'running', attempts: 1 })
    expect(await recordJobError(db.client(), { id: 'j', attempts: 1 }, SIN_CREDITOS)).toBe('account')
    expect(db.rows('analysis_jobs')[0]).toMatchObject({ status: 'queued', attempts: 0, error: SIN_CREDITOS })
  })

  it('el token de Instagram caído pausa solo ese job (failed revivible, sin gastar el intento)', async () => {
    const db = new FakeDb()
    db.rows('analysis_jobs').push({ id: 'j', video_id: 'v', status: 'running', attempts: 2 })
    expect(await recordJobError(db.client(), { id: 'j', attempts: 2 }, TOKEN_IG, NOW)).toBe('paused')
    expect(db.rows('analysis_jobs')[0]).toMatchObject({ status: 'failed', attempts: 1, error: TOKEN_IG, finished_at: NOW.toISOString() })
    expect(isAccountError(db.rows('analysis_jobs')[0].error as string)).toBe(true) // el cron lo revive
  })

  it('un error del video reintenta y al tercer intento queda failed', async () => {
    const db = new FakeDb()
    db.rows('analysis_jobs').push({ id: 'j', video_id: 'v', status: 'running', attempts: 2 })
    expect(await recordJobError(db.client(), { id: 'j', attempts: 2 }, SIN_ARCHIVO)).toBe('retry')
    expect(db.rows('analysis_jobs')[0]).toMatchObject({ status: 'queued', attempts: 2 })

    expect(await recordJobError(db.client(), { id: 'j', attempts: 3 }, SIN_ARCHIVO)).toBe('failed')
    expect(db.rows('analysis_jobs')[0].status).toBe('failed')
  })

  it('usa los intentos del claim: no relee la tabla', async () => {
    const db = new FakeDb()
    db.rows('analysis_jobs').push({ id: 'j', video_id: 'v', status: 'running', attempts: 99 })
    expect(await recordJobError(db.client(), { id: 'j', attempts: 1 }, SIN_ARCHIVO)).toBe('retry')
  })

  it('si la escritura falla, tira en vez de informar un resultado que no quedó guardado', async () => {
    const db = new FakeDb()
    db.rows('analysis_jobs').push({ id: 'j', video_id: 'v', status: 'running', attempts: 1 })
    db.failingOps.add('update analysis_jobs')
    await expect(recordJobError(db.client(), { id: 'j', attempts: 1 }, SIN_CREDITOS)).rejects.toThrow(/analysis_jobs/)
  })
})

describe('enqueueUnanalyzed con jobs fallados', () => {
  it('revive los que fallaron por la cuenta y deja afuera los que fallaron por el video', async () => {
    const db = new FakeDb()
    db.rows('platform_accounts').push({ id: 'pa-ig', account_id: 'acc' })
    db.rows('videos').push(
      { id: 'sin-creditos', url: 'u1', platform: 'instagram', published_at: '2026-11-20T20:00:00Z', platform_account_id: 'pa-ig' },
      { id: 'token-caido', url: 'u2', platform: 'instagram', published_at: '2026-11-21T20:00:00Z', platform_account_id: 'pa-ig' },
      { id: 'sin-archivo', url: 'u3', platform: 'instagram', published_at: '2026-11-19T20:00:00Z', platform_account_id: 'pa-ig' },
    )
    db.rows('analysis_jobs').push(
      { id: 'j1', video_id: 'sin-creditos', status: 'failed', attempts: 3, error: SIN_CREDITOS, finished_at: '2026-11-30T17:00:00Z' },
      { id: 'j2', video_id: 'token-caido', status: 'failed', attempts: 3, error: TOKEN_IG, finished_at: '2026-12-01T23:55:00Z' },
      { id: 'j3', video_id: 'sin-archivo', status: 'failed', attempts: 3, error: SIN_ARCHIVO, finished_at: '2026-11-30T17:00:00Z' },
    )

    const out = await enqueueUnanalyzed(db.client(), 'acc', 10, NOW, new Set(['instagram']))

    expect(out.queued).toBe(2)
    const jobs = db.rows('analysis_jobs')
    expect(jobs).toHaveLength(3) // revive los existentes, no duplica
    expect(jobs.find((j) => j.id === 'j1')).toMatchObject({ status: 'queued', attempts: 0, finished_at: null })
    expect(jobs.find((j) => j.id === 'j2')).toMatchObject({ status: 'queued', attempts: 0 })
    expect(jobs.find((j) => j.id === 'j3')).toMatchObject({ status: 'failed', attempts: 3 })
  })
})

describe('enqueueUnanalyzed: carrera con otra corrida', () => {
  it('no revive un job que entre la lectura y la escritura ya volvió a la cola y lo reclamó un worker', async () => {
    const db = new FakeDb()
    db.rows('platform_accounts').push({ id: 'pa-ig', account_id: 'acc' })
    db.rows('videos').push({ id: 'v', url: 'u1', platform: 'instagram', published_at: '2026-11-20T20:00:00Z', platform_account_id: 'pa-ig' })
    db.rows('analysis_jobs').push({ id: 'j', video_id: 'v', status: 'failed', attempts: 3, error: SIN_CREDITOS })

    // La otra corrida lo reencola y un worker lo reclama justo después de que este cron leyó la fila
    const client = db.client()
    const realFrom = client.from.bind(client)
    let calls = 0 // 1ª: lectura de jobs, 2ª: el update que revive
    ;(client as unknown as { from: (t: string) => unknown }).from = (table: string) => {
      if (table === 'analysis_jobs' && ++calls === 2) Object.assign(db.rows('analysis_jobs')[0], { status: 'running', attempts: 1 })
      return realFrom(table)
    }

    const out = await enqueueUnanalyzed(client, 'acc', 10, NOW, new Set(['instagram']))
    expect(out.queued).toBe(0)
    expect(db.rows('analysis_jobs')[0]).toMatchObject({ status: 'running', attempts: 1 })
  })
})
