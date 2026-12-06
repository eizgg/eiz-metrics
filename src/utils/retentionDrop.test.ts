import { expect, it } from 'vitest'
import { toChartPoints } from '../components/RetentionChart'
import { largestRetentionDrop, peerLoss } from './retentionDrop'

it('encuentra una caída entre muestras reales incluso después de un repunte', () => {
  const points = [85, 82, 90, 64].map((retention, x) => ({ x, retention }))
  expect(largestRetentionDrop(points)).toEqual({ start: 2, end: 3, from: 90, to: 64 })
})

it('omite curvas vacías, ascendentes e intervalos de duración cero', () => {
  expect(largestRetentionDrop([])).toBeNull()
  expect(largestRetentionDrop([{ x: 1, retention: 70 }, { x: 1, retention: 60 }, { x: 2, retention: 90 }])).toBeNull()
})

it('conserva muestras subsegundo y compara solo tramos cubiertos por el par', () => {
  const points = toChartPoints([{ t: 0.01, ratio: 1 }, { t: 0.02, ratio: 0.6 }, { t: 0.03, ratio: 0.59 }], 5)
  expect(largestRetentionDrop(points)).toEqual({ start: 0.05, end: 0.1, from: 100, to: 60 })
  expect(peerLoss(points, 0.075, 0.1)).toBeCloseTo(20)
  expect(peerLoss(points, 0, 0.1)).toBeNull()
})
