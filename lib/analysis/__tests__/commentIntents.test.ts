import { expect, it } from 'vitest'
import { FakeDb } from '../../ingest/__tests__/fakeSupabase.js'
import { loadCommentIntents } from '../pipeline.js'

it('lee más de una página y llega a videos fuera de los primeros 500', async () => {
  const db = new FakeDb()
  const ids = Array.from({ length: 501 }, (_, i) => String(i))
  for (let i = 0; i < 501; i++) {
    db.rows('video_comments').push({ id: String(i).padStart(4, '0'), video_id: ids[500], intent: 'pregunta' })
  }
  expect(await loadCommentIntents(db.client(), ids)).toHaveLength(501)
})
