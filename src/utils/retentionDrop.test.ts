import { expect, it } from 'vitest'
import { largestRetentionDrop } from './retentionDrop'

it('encuentra una caída entre muestras reales incluso después de un repunte', () => {
  const points = [85, 82, 90, 64].map((retention, x) => ({ x, retention }))
  expect(largestRetentionDrop(points)).toEqual({ start: 2, end: 3, from: 90, to: 64 })
})

it('omite curvas vacías, ascendentes e intervalos de duración cero', () => {
  expect(largestRetentionDrop([])).toBeNull()
  expect(largestRetentionDrop([{ x: 1, retention: 70 }, { x: 1, retention: 60 }, { x: 2, retention: 90 }])).toBeNull()
})
