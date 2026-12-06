import { expect, it } from 'vitest'
import { FakeDb } from '../../ingest/__tests__/fakeSupabase.js'
import { loadAnalysisVideos } from '../pipeline.js'

it('recupera snapshots de varias páginas aun con timestamps iguales', async () => {
  const db = new FakeDb()
  db.maxSelectRows = 250
  db.rows('platform_accounts').push({ id: 'p', account_id: 'a' })
  db.rows('videos').push({ id: 'v', platform_account_id: 'p', published_at: '2026-08-01' })
  for (let i = 1001; i >= 0; i--) {
    db.rows('video_retention_curves').push({ id: String(i).padStart(4, '0'), video_id: 'v', fetched_at: new Date(i * 1000).toISOString(), points: [{ t: 0, ratio: i / 1002 }] })
    db.rows('video_metrics').push({ id: String(i).padStart(4, '0'), video_id: 'v', fetched_at: '2026-08-02', views: i })
  }
  const [video] = await loadAnalysisVideos(db.client(), 'a')
  expect(video.retentionCurve).toEqual([{ t: 0, ratio: 1001 / 1002 }])
  expect(video.series).toHaveLength(1002)
  expect(new Set(video.series.map((p) => p.views)).size).toBe(1002)
})
