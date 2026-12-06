// Scoring por video contra la mediana de su cuenta y plataforma (sección 6.1).

import {
  ageDays,
  engagementRate,
  followerConversion,
  latestPoint,
  median,
  retention,
  saveRate,
  shareRate,
  velocity24h,
  velocity72h,
  velocity7d,
} from './metrics.js'
import type { AnalysisVideo, Classification, IndexSet, VideoScore } from './types.js'

export const BASELINE_SIZE = 30 // últimos N videos de la misma plataforma
export const MIN_BASELINE = 3 // mínimo de videos comparables para dar un índice

export function classify(index: number | null): Classification | null {
  if (index === null) return null
  if (index > 2.5) return 'exploto'
  if (index > 1.3) return 'arriba'
  if (index < 0.7) return 'abajo'
  return 'normal'
}

type Window = '7d' | '72h' | '24h'

interface VideoFacts {
  video: AnalysisVideo
  views: Record<Window, number | null>
  matureViews: number | null
  engagement: number | null
  retention: number | null
  save: number | null
  share: number | null
  conversion: number | null
}

function factsOf(video: AnalysisVideo): VideoFacts {
  const latest = latestPoint(video.series)
  return {
    video,
    views: {
      '7d': velocity7d(video.series, video.publishedAt),
      '72h': velocity72h(video.series, video.publishedAt),
      '24h': velocity24h(video.series, video.publishedAt),
    },
    matureViews: latest && ageDays(video.publishedAt, new Date(latest.fetchedAt)) >= 7 ? latest.views : null,
    engagement: latest && latest.views > 0 ? engagementRate(latest) : null,
    retention: latest ? retention(latest, video.durationSeconds) : null,
    save: latest && latest.views > 0 ? saveRate(latest) : null,
    share: latest && latest.views > 0 ? shareRate(latest) : null,
    conversion: latest ? followerConversion(latest) : null,
  }
}

function indexAgainst(value: number | null, baseline: Array<number | null>): number | null {
  if (value === null) return null
  const nums = baseline.filter((b): b is number => b !== null)
  if (nums.length < MIN_BASELINE) return null
  const med = median(nums)
  if (med === null || med <= 0) return null
  return Math.round((value / med) * 100) / 100
}

/**
 * Calcula el score de todos los videos. La baseline de cada video son los últimos
 * BASELINE_SIZE videos anteriores de su misma plataforma.
 */
export function scoreVideos(videos: AnalysisVideo[], now: Date = new Date()): VideoScore[] {
  const facts = videos.map(factsOf)
  const byPlatform = new Map<string, VideoFacts[]>()
  for (const f of facts) {
    const list = byPlatform.get(f.video.platform) ?? []
    list.push(f)
    byPlatform.set(f.video.platform, list)
  }
  for (const list of byPlatform.values()) {
    list.sort((a, b) => Date.parse(b.video.publishedAt) - Date.parse(a.video.publishedAt))
  }

  return facts.map((f) => {
    const peers = (byPlatform.get(f.video.platform) ?? [])
      .filter((p) => Date.parse(p.video.publishedAt) < Date.parse(f.video.publishedAt))
      .slice(0, BASELINE_SIZE)

    // Se prueba cada ventana con dato (7d, 72h, 24h) y, si ninguna tiene 3 pares comparables, el acumulado.
    // Un video con serie de 7 días cuyos pares son historial importado (un snapshot tardío) se compara por acumulado.
    const window = (['7d', '72h', '24h'] as const).find((key) => f.views[key] !== null)
    const age = ageDays(f.video.publishedAt, now)
    let performance: number | null = null
    let used: VideoScore['basis'] | null = null
    for (const key of ['7d', '72h', '24h'] as const) {
      if (f.views[key] === null) continue
      performance = indexAgainst(f.views[key], peers.map((p) => p.views[key]))
      if (performance !== null) { used = key; break }
    }
    if (performance === null) {
      performance = indexAgainst(f.matureViews, peers.map((p) => p.matureViews))
      if (performance !== null) used = 'lifetime'
    }
    const indices: IndexSet = {
      performance,
      retention: indexAgainst(f.retention, peers.map((p) => p.retention)),
      engagement: indexAgainst(f.engagement, peers.map((p) => p.engagement)),
      save: indexAgainst(f.save, peers.map((p) => p.save)),
      share: indexAgainst(f.share, peers.map((p) => p.share)),
      followerConversion: indexAgainst(f.conversion, peers.map((p) => p.conversion)),
    }

    const basis = used ?? window ?? (f.video.series.length > 0 && ageDays(f.video.publishedAt, now) >= 7 ? 'lifetime' : 'partial')
    return {
      videoId: f.video.id,
      provisional: age < 7,
      basis,
      ageDays: Math.round(age * 100) / 100,
      velocity24h: f.views['24h'],
      velocity72h: f.views['72h'],
      velocity7d: f.views['7d'],
      indices,
      classification: classify(indices.performance),
    }
  })
}
