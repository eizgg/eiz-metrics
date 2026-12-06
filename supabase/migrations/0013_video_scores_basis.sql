-- 0013 — qué ventana se usó para el índice de vistas: '7d', '72h', '24h', 'lifetime' (acumulado) o 'partial'.
-- Antes el front la deducía de las velocidades guardadas, que no siempre coincide con la que se usó.
alter table public.video_scores add column if not exists basis text;
