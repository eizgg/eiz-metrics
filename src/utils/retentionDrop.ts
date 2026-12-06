// Los puntos del gráfico ya están ordenados y expresados en su unidad visible.
export function largestRetentionDrop(points: Array<{ x: number; retention: number }>) {
  let largest: { start: number; end: number; from: number; to: number } | null = null
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    const loss = a.retention - b.retention
    if (b.x > a.x && loss > (largest ? largest.from - largest.to : 0)) {
      largest = { start: a.x, end: b.x, from: a.retention, to: b.retention }
    }
  }
  return largest
}
