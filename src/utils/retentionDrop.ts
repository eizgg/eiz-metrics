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

// Interpolación limitada al intervalo observado. La pérdida se expresa en puntos porcentuales.
export function peerLoss(points: Array<{ x: number; retention: number }>, start: number, end: number) {
  // El tramo se escala a la duración del par: un error de redondeo no puede sacarlo de su rango observado
  // (ej. (0.37/37)*33 = 0.32999999999999996 frente a un primer punto en 0.33).
  const EPS = 1e-9
  function at(x: number) {
    if (!points.length) return null
    if (Math.abs(x - points[0].x) < EPS) return points[0].retention
    if (Math.abs(x - points[points.length - 1].x) < EPS) return points[points.length - 1].retention
    const i = points.findIndex((p) => p.x >= x)
    if (i < 0) return null
    const b = points[i]
    if (b.x === x) return b.retention
    if (!i) return null
    const a = points[i - 1]
    return a.retention + (b.retention - a.retention) * (x - a.x) / (b.x - a.x)
  }
  const a = at(start)
  const b = at(end)
  return a === null || b === null ? null : a - b
}
