-- =====================================================================
-- MillaOps Hub — Migración: Distrito (Fase 1 del motor multi-distrito)
-- =====================================================================
-- Agrega la dimensión `distrito` a técnicos y lotes de carga, y cambia la
-- regla "un solo despacho activo" por "un despacho activo POR DISTRITO".
--
-- - Sin CHECK sobre los valores: los distritos viven en el registro de la app
--   (`src/config/distritos.ts`) y se agregan sin migrar la base.
-- - Las filas existentes quedan en 'cali_sur' por el DEFAULT.
-- - No toca `reglas_asignacion` ni sus índices.
-- - Idempotente: puede ejecutarse más de una vez sin error ni efecto extra.
--
-- Ejecutar en el SQL Editor de Supabase.
-- =====================================================================

BEGIN;

-- 1. Técnicos: distrito al que pertenecen.
ALTER TABLE public.tecnicos
  ADD COLUMN IF NOT EXISTS distrito TEXT NOT NULL DEFAULT 'cali_sur';

-- 2. Lotes de carga: distrito del despacho.
ALTER TABLE public.lotes_carga
  ADD COLUMN IF NOT EXISTS distrito TEXT NOT NULL DEFAULT 'cali_sur';

-- 3. Línea base única por distrito (antes: única global).
--    Hoy existe como máximo una línea base, que queda en 'cali_sur', así que el
--    nuevo índice no puede encontrar duplicados al crearse.
DROP INDEX IF EXISTS public.idx_unico_lote_linea_base;

CREATE UNIQUE INDEX IF NOT EXISTS idx_unico_lote_linea_base_distrito
  ON public.lotes_carga (distrito)
  WHERE es_linea_base = TRUE;

COMMIT;
