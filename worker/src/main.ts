/**
 * Worker de análisis de video (Fase E). Corre fuera de Vercel: GitHub Actions (.github/workflows/analysis-worker.yml) o Docker.
 * Consume analysis_jobs con claim_analysis_job() (atómico, varios workers no se pisan).
 *
 * Uso: npx tsx worker/src/main.ts                    # loop infinito
 *      npx tsx worker/src/main.ts --once             # procesa la cola y sale
 *      npx tsx worker/src/main.ts --once --max 15    # procesa como mucho 15 jobs (tope de gasto por corrida)
 */
import { config } from 'dotenv'
import { createServiceClient } from '../../lib/ingest/sync.js'
import { processJob } from './pipeline.js'
import type { AnalysisJob } from './pipeline.js'
import { parseMaxJobs } from './args.js'
import { recordJobError } from '../../lib/video-analysis/queue.js'

config()

const IDLE_MS = 30_000

type ClaimedJob = AnalysisJob & { attempts: number }

async function claim(supabase: ReturnType<typeof createServiceClient>): Promise<ClaimedJob | null> {
  const { data, error } = await supabase.rpc('claim_analysis_job')
  if (error) throw new Error(`claim_analysis_job: ${error.message}`)
  const rows = (data ?? []) as ClaimedJob[]
  return rows[0] ?? null
}

async function main() {
  const once = process.argv.includes('--once')
  const maxJobs = parseMaxJobs(process.argv)
  const supabase = createServiceClient()
  const tope = Number.isFinite(maxJobs) ? `, tope ${maxJobs} jobs` : ''
  console.log(`🎬 Worker de análisis iniciado (${once ? 'una pasada' : 'loop'}${tope})`)

  let processed = 0
  let paused = 0
  for (;;) {
    if (processed >= maxJobs) {
      console.log(`⏹️  Tope de ${maxJobs} jobs alcanzado; el resto queda en cola para la próxima corrida`)
      break
    }
    const job = await claim(supabase)
    if (!job) {
      if (once) break
      await new Promise((r) => setTimeout(r, IDLE_MS))
      continue
    }
    console.log(`▶️  Job ${job.id} (video ${job.video_id})`)
    let out: Awaited<ReturnType<typeof processJob>>
    try {
      out = await processJob(supabase, job)
    } catch (err) {
      const message = (err as Error).message
      // Si esta escritura falla, el error sube y la corrida termina: no se informa algo que no quedó guardado
      const outcome = await recordJobError(supabase, job, message)
      if (outcome === 'account') {
        // Sin créditos o API key caída: seguir solo quemaría la cola. El job vuelve a la cola sin gastar el
        // intento y la corrida termina en rojo para que se note en GitHub Actions.
        console.error(`🛑 Error de la cuenta de Anthropic, corto la corrida (el job ${job.id} vuelve a la cola): ${message}`)
        process.exitCode = 1
        break
      }
      if (outcome === 'paused') {
        // Token de Instagram caído: afecta solo a esa cuenta. El job queda en pausa (el cron lo revive) y se sigue
        // con el resto. No cuenta para el tope: no gastó Anthropic.
        paused++
        console.error(`⏸️  Job ${job.id} en pausa por las credenciales de Instagram: ${message}`)
        continue
      }
      processed++
      console.error(`❌ Job ${job.id} (${outcome === 'failed' ? 'sin más intentos' : 'se reintenta'}): ${message}`)
      continue
    }
    processed++
    const { error } = await supabase
      .from('analysis_jobs')
      .update({ status: 'done', finished_at: new Date().toISOString(), error: null, model: out.model, input_tokens: out.inputTokens, output_tokens: out.outputTokens, cost_usd: out.costUsd })
      .eq('id', job.id)
    if (error) throw new Error(`No se pudo marcar el job ${job.id} como hecho: ${error.message}`)
    console.log(`✅ Job ${job.id}: ${out.inputTokens} tokens in / ${out.outputTokens} out`)
  }
  if (paused > 0) {
    console.error(`🛑 ${paused} job(s) en pausa por las credenciales de Instagram: renová el token`)
    process.exitCode = 1
  }
}

main().catch((err) => {
  console.error('❌', (err as Error).message)
  process.exit(1)
})
