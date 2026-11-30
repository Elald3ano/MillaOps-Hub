-- =====================================================================
-- MillaOps Hub — Migración: Línea base atómica por distrito (Fase 3)
-- =====================================================================
-- 1. Función `activar_linea_base(p_distrito, p_lote)`: promueve un lote
--    provisional (ya cargado con todos sus servicios) a línea base de SU
--    distrito y elimina los demás lotes de ese distrito, todo en una sola
--    transacción. La app la invoca vía `supabase.rpc(...)` como último paso
--    de `reemplazarServiciosActivos`.
--
--    Por qué en SQL: el índice único parcial
--    `idx_unico_lote_linea_base_distrito` se verifica fila a fila y cada
--    llamada HTTP de PostgREST es una transacción distinta. Hacer el cambio
--    desde el cliente dejaría siempre un instante sin línea base. Dentro de
--    esta función el distrito pasa del lote viejo al nuevo de forma atómica:
--    si algo falla, Postgres revierte todo y la línea base anterior sigue
--    intacta.
--
--    Garantías:
--    - Serializa cargas simultáneas del MISMO distrito con un advisory lock
--      de transacción (distritos distintos no se bloquean entre sí).
--    - Verifica que el lote pertenece al distrito indicado.
--    - Verifica que el lote está completo: el número real de servicios debe
--      coincidir con `total_servicios` (que la app fija al crear el lote con
--      la cantidad final). Un `total_servicios` NULL NO se salta la
--      verificación: se rechaza.
--    - Solo toca lotes de `p_distrito`: el borrado en cascada nunca alcanza
--      servicios de otro distrito.
--
--    ⚠️ Carga concurrente: el DELETE final elimina TODOS los demás lotes del
--    distrito, incluido el lote provisional de otra carga que esté en curso
--    en ese mismo distrito. Esa otra carga fallará con un mensaje claro
--    (al insertar sus servicios, por la FK hacia un lote inexistente, o al
--    activar: "Lote ... no existe en el distrito ..."). Nunca deja al
--    distrito sin línea base: gana la última carga que se activa.
--
-- 2. `auditorias_cierres.distrito` (decisión D2): la última auditoría se
--    guarda y se lee por distrito. Las filas existentes quedan en 'cali_sur'.
--    Sin CHECK: los distritos viven en `src/config/distritos.ts`.
--
-- Idempotente: puede ejecutarse más de una vez sin error ni efecto extra.
-- No toca `reglas_asignacion` ni sus índices.
-- Ejecutar en el SQL Editor de Supabase ANTES de desplegar el código de la
-- Fase 3 (sin la función, las cargas abortan sin borrar nada).
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- 1. Función de activación atómica de la línea base por distrito
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.activar_linea_base(p_distrito TEXT, p_lote UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_esperados INTEGER;
  v_reales    INTEGER;
  v_borrados  INTEGER;
BEGIN
  -- Serializa cargas simultáneas del mismo distrito hasta el fin de la
  -- transacción (se libera solo con COMMIT/ROLLBACK).
  PERFORM pg_advisory_xact_lock(hashtext(p_distrito));

  -- El lote debe existir y pertenecer al distrito indicado.
  SELECT total_servicios
    INTO v_esperados
    FROM public.lotes_carga
   WHERE id = p_lote
     AND distrito = p_distrito;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lote % no existe en el distrito % (¿otra carga del mismo distrito lo reemplazó?)',
      p_lote, p_distrito;
  END IF;

  -- El lote debe estar completo. Un total NULL no se salta la verificación.
  SELECT count(*)
    INTO v_reales
    FROM public.servicios
   WHERE lote_id = p_lote;

  IF v_esperados IS NULL OR v_reales <> v_esperados THEN
    RAISE EXCEPTION 'Lote % incompleto: % de % servicios. No se activó la línea base.',
      p_lote, v_reales, COALESCE(v_esperados::TEXT, 'NULL');
  END IF;

  -- Cambio de línea base dentro del distrito (orden necesario por el índice
  -- único parcial sobre distrito WHERE es_linea_base = TRUE).
  UPDATE public.lotes_carga
     SET es_linea_base = FALSE
   WHERE distrito = p_distrito
     AND es_linea_base
     AND id <> p_lote;

  UPDATE public.lotes_carga
     SET es_linea_base = TRUE
   WHERE id = p_lote;

  -- Elimina los demás lotes del distrito (la cascada borra solo sus
  -- servicios). ⚠️ Incluye el lote provisional de otra carga concurrente del
  -- mismo distrito: esa carga fallará con mensaje claro (ver cabecera).
  DELETE FROM public.lotes_carga
   WHERE distrito = p_distrito
     AND id <> p_lote;

  GET DIAGNOSTICS v_borrados = ROW_COUNT;
  RETURN v_borrados;
END;
$$;

COMMENT ON FUNCTION public.activar_linea_base(TEXT, UUID) IS
  'Promueve atómicamente un lote completo a línea base de su distrito y borra los demás lotes de ese distrito. Ver migration_linea_base_atomica.sql.';

GRANT EXECUTE ON FUNCTION public.activar_linea_base(TEXT, UUID) TO anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. Distrito en la auditoría de cierres (D2)
-- ---------------------------------------------------------------------
ALTER TABLE public.auditorias_cierres
  ADD COLUMN IF NOT EXISTS distrito TEXT NOT NULL DEFAULT 'cali_sur';

COMMIT;
