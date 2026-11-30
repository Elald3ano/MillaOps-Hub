-- MillaOps Hub · Fase 4 · Paso 13: canonizar ciudades y limpiar filas huérfanas
-- Diagnóstico del paso 0 (30-nov-2026):
--   a1: 4 reglas "Los Mangos - Cali" (alias muerto en el motor)  → ciudad = 'Cali'
--   a2: 1 fila tecnicos_ciudades "Buenaventura" duplicada de "BuenaVentura" del mismo técnico → borrar
--   d : "Medellín" (fuera de todo distrito): 2 reglas + 1 fila de catálogo → borrar
--   b1 = 0 y b2 = 0: el UPDATE no choca con idx_regla_especialidad_unica ni crea doble titular.
-- Atómica (aborta si un conteo no coincide) e idempotente (re-ejecutada no hace nada).

DO $$
DECLARE
  v_mangos int; v_bv int; v_med_r int; v_med_c int; n int;
BEGIN
  SELECT count(*) INTO v_mangos FROM reglas_asignacion
   WHERE btrim(ciudad) = 'Los Mangos - Cali';
  SELECT count(*) INTO v_bv FROM tecnicos_ciudades tc
   WHERE btrim(tc.ciudad) = 'Buenaventura'
     AND EXISTS (SELECT 1 FROM tecnicos_ciudades x
                  WHERE x.tecnico_id = tc.tecnico_id AND btrim(x.ciudad) = 'BuenaVentura');
  SELECT count(*) INTO v_med_r FROM reglas_asignacion
   WHERE lower(btrim(ciudad)) IN ('medellín', 'medellin');
  SELECT count(*) INTO v_med_c FROM catalogo_barrios
   WHERE lower(btrim(ciudad)) IN ('medellín', 'medellin');

  IF v_mangos NOT IN (0, 4) OR v_bv NOT IN (0, 1)
     OR v_med_r NOT IN (0, 2) OR v_med_c NOT IN (0, 1) THEN
    RAISE EXCEPTION 'Conteos inesperados (mangos=%, buenaventura=%, medellin_reglas=%, medellin_catalogo=%). No se cambió nada.',
      v_mangos, v_bv, v_med_r, v_med_c;
  END IF;

  UPDATE reglas_asignacion SET ciudad = 'Cali' WHERE btrim(ciudad) = 'Los Mangos - Cali';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> v_mangos THEN RAISE EXCEPTION 'Los Mangos: esperadas %, tocadas %', v_mangos, n; END IF;

  DELETE FROM tecnicos_ciudades tc
   WHERE btrim(tc.ciudad) = 'Buenaventura'
     AND EXISTS (SELECT 1 FROM tecnicos_ciudades x
                  WHERE x.tecnico_id = tc.tecnico_id AND btrim(x.ciudad) = 'BuenaVentura');
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> v_bv THEN RAISE EXCEPTION 'Buenaventura: esperadas %, tocadas %', v_bv, n; END IF;

  DELETE FROM reglas_asignacion WHERE lower(btrim(ciudad)) IN ('medellín', 'medellin');
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> v_med_r THEN RAISE EXCEPTION 'Medellín reglas: esperadas %, tocadas %', v_med_r, n; END IF;

  DELETE FROM catalogo_barrios WHERE lower(btrim(ciudad)) IN ('medellín', 'medellin');
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> v_med_c THEN RAISE EXCEPTION 'Medellín catálogo: esperadas %, tocadas %', v_med_c, n; END IF;
END $$;
