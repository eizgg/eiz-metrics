-- Timestamps de los cortes visuales detectados en cada nuevo análisis.
alter table public.video_content add column if not exists scene_times double precision[];

-- La seguridad por fila del usuario se aplica tanto al video como a sus pares.
create or replace function public.retention_peers(target_id uuid)
returns table(duration_seconds numeric, points jsonb)
language sql stable security invoker set search_path = public as $$
  select p.duration_seconds::numeric, c.points
  from videos v
  join videos p on p.platform_account_id = v.platform_account_id
    and p.platform = v.platform and p.published_at < v.published_at
    and p.duration_seconds between v.duration_seconds * 0.8 and v.duration_seconds * 1.2
  cross join lateral (
    select r.points from video_retention_curves r where r.video_id = p.id
    order by r.fetched_at desc nulls last, r.id desc limit 1
  ) c
  where v.id = target_id and v.duration_seconds > 0
  order by p.published_at desc, p.id limit 30
$$;
revoke all on function public.retention_peers(uuid) from public;
grant execute on function public.retention_peers(uuid) to authenticated;
