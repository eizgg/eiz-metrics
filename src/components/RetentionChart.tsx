import { Area, AreaChart, ReferenceLine, CartesianGrid, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { median } from '../../lib/analysis/metrics'
import { largestRetentionDrop, peerLoss } from '../utils/retentionDrop'
import { ChartTooltip } from './ChartTooltip'
import type { RetentionCurvePoint, StructureBeat, TranscriptSegment } from '../types/content'

interface RetentionChartProps {
  curve: RetentionCurvePoint[]
  durationSeconds: number | null
  cuts: number[] | null
  peers: Array<{ duration_seconds: number; points: RetentionCurvePoint[] }>
  segments: TranscriptSegment[]
  structure: StructureBeat[] | null
}

export const BEAT_COLORS: Record<string, string> = {
  hook: '#a855f7',
  desarrollo: '#38bdf8',
  giro: '#eab308',
  cta: '#22c55e',
}

// Convierte t (ratio 0..1 o segundos) a segundos si hay duración, si no a % del video
export function toChartPoints(curve: RetentionCurvePoint[], durationSeconds: number | null): Array<{ x: number; retention: number }> {
  const maxT = Math.max(...curve.map((p) => p.t))
  const isRatio = maxT <= 1
  const scale = isRatio ? (durationSeconds ?? 100) : 1
  return [...curve]
    .sort((a, b) => a.t - b.t)
    .map((p) => ({ x: p.t * scale, retention: p.ratio * 100 }))
}

const formatTime = (value: number) => value.toLocaleString('es-AR', { maximumSignificantDigits: 8 })

export function RetentionChart({ curve, durationSeconds, structure, segments, cuts, peers }: RetentionChartProps) {
  const data = toChartPoints(curve, durationSeconds)
  const unit = durationSeconds !== null || Math.max(...curve.map((p) => p.t)) > 1 ? 's' : '%'

  const drop = largestRetentionDrop(data)
  const beats = unit === 's' ? structure : null
  const lines = drop && unit === 's' ? segments.filter((s) => s.end > drop.start && s.start < drop.end) : []

  const losses = drop && durationSeconds && durationSeconds > 0 ? peers.map((peer) =>
    peerLoss(toChartPoints(peer.points, peer.duration_seconds), drop.start / durationSeconds * peer.duration_seconds, drop.end / durationSeconds * peer.duration_seconds)
  ).filter((v): v is number => v !== null) : []
  const typical = losses.length >= 3 ? median(losses) : null
  return (
    <div>
      <ResponsiveContainer width="100%" height={240}>
        <AreaChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="grad-retention" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="#a855f7" stopOpacity={0.4} />
              <stop offset="95%" stopColor="#a855f7" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(168,85,247,0.08)" />
          {unit === 's' && cuts?.map((t) => <ReferenceLine key={t} x={t} stroke="#94a3b8" strokeDasharray="2 5" />)}
          {beats?.map((b, i) => (
            <ReferenceArea key={`${b.beat}-${i}`} x1={b.start} x2={b.end} fill={BEAT_COLORS[b.beat] ?? '#a855f7'} fillOpacity={0.1} />
          ))}
          <XAxis dataKey="x" type="number" domain={[0, 'dataMax']} tickFormatter={(v: number) => `${v}${unit}`} tick={{ fill: '#6b7280', fontSize: 11 }} axisLine={false} tickLine={false} />
          <YAxis domain={[0, 100]} tickFormatter={(v: number) => `${v}%`} tick={{ fill: '#6b7280', fontSize: 11 }} axisLine={false} tickLine={false} width={40} />
          <Tooltip labelFormatter={(x) => `${formatTime(Number(Number(x).toFixed(1)))}${unit}`} content={<ChartTooltip formatter={(v) => `${Number(v.toFixed(2))}%`} />} />
          <Area type="monotone" dataKey="retention" name="Retención" stroke="#a855f7" strokeWidth={2} fill="url(#grad-retention)" dot={false} />
        </AreaChart>
      </ResponsiveContainer>
      {drop && (
        <div style={{ marginTop: 10 }}>
          <strong>Mayor caída entre mediciones</strong>
          <div>{formatTime(drop.start)}–{formatTime(drop.end)} {unit} · de {Number(drop.from.toFixed(2))}% a {Number(drop.to.toFixed(2))}% ({(drop.from - drop.to).toFixed(1)} puntos porcentuales)</div>
          {typical !== null && <p>Caída mediana en ese tramo relativo: {typical.toFixed(1)} puntos en {losses.length} videos anteriores de duración similar.</p>}
          {lines.length > 0 && <p>Transcripción en ese tramo: «{lines.map((s) => s.text).join(' ')}»</p>}
        </div>
      )}
      {beats && beats.length > 0 && (
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 8 }}>
          {beats.map((b, i) => (
            <span key={i} style={{ fontSize: 12, color: BEAT_COLORS[b.beat] ?? '#9ca3af' }}>
              ● {b.beat} ({b.start}–{b.end}s)
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
