-- =====================================================================
-- MillaOps Hub — Migración Los Mangos (reglas, catálogo, ciudad activa)
-- =====================================================================
-- Contexto: el commit a27afc4 (en producción) convirtió "Los Mangos" en
-- sucursal propia de cali_sur. Antes era alias de Cali, y la Fase 4
-- (migration_fase4_canonizar.sql) movió sus 4 reglas a 'Cali'. Desde
-- a27afc4 los servicios llegan con ciudad 'Los Mangos', así que esas reglas
-- ya no cruzan.
--
-- Barrios de Los Mangos (un único técnico titular): Marroquín, Alfonso
-- Bonilla, Alrio Mora y Los Naranjos. Esta migración solo mueve lo que ya
-- existe (Marroquín y Alfonso Bonilla). Las reglas de Alrio Mora y Los
-- Naranjos se crean desde la UI.
--
-- Pasos:
--   1. reglas_asignacion: 4 reglas 'Cali' (marroquin / alfonsobonilla) → 'Los Mangos'
--   2. catalogo_barrios: filas 'Los Mangos - Cali' → 'Los Mangos'
--   3. tecnicos_ciudades: 'Los Mangos' como ciudad activa del titular (si falta)
--   4. Conteos finales
--   5. Reversión (comentada, al final)
--
-- Atómica: todo va en BEGIN … COMMIT. Cualquier verificación fallida lanza
-- RAISE EXCEPTION y aborta la transacción completa (no queda nada a medias).
-- Si se ejecuta dos veces, el paso 1 aborta (ya no hay reglas en 'Cali'):
-- no hay doble aplicación.
--
-- Normalización (idéntica a src/lib/normalizer.ts):
--   limpiarTexto  → minúsculas, sin tildes, solo [a-z0-9]
--   limpiarBarrio → limpiarTexto(limpiarPrefijoNodo(barrio)); el prefijo de
--                   nodo es PREFIJO_NODO_REGEX ("M1 ", "M2 - ", "CEN04 ", "JAMD-01 ")
-- Las tildes se quitan con translate() (no se asume la extensión unaccent).
-- Las funciones son temporales (pg_temp): desaparecen al cerrar la sesión.
-- =====================================================================

BEGIN;

-- Quita tildes de mayúsculas y minúsculas antes de lower(), para no depender
-- de la configuración regional (collation) de la base.
CREATE OR REPLACE FUNCTION pg_temp.lm_norm_texto(t text) RETURNS text LANGUAGE sql AS $f$
  SELECT regexp_replace(
           lower(translate(coalesce(t, ''),
             'áéíóúüñàèìòùâêîôûäëïöçÁÉÍÓÚÜÑÀÈÌÒÙÂÊÎÔÛÄËÏÖÇ',
             'aeiouunaeiouaeiouaeiocAEIOUUNAEIOUAEIOUAEIOC')),
           '[^a-z0-9]', '', 'g')
$f$;

-- limpiarPrefijoNodo: barrio.replace(REGEX, '').trim() || barrio.trim()
CREATE OR REPLACE FUNCTION pg_temp.lm_norm_barrio(b text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.lm_norm_texto(
           coalesce(
             nullif(btrim(regexp_replace(coalesce(b, ''),
                    '^[a-zA-Z]{1,4}-?[0-9]{1,3}(\s*-\s*|\s+|-)(?=.+)', '')), ''),
             btrim(coalesce(b, ''))))
$f$;

-- Reglas candidatas, fijadas por id antes de tocar nada. Los pasos 1 y 3 trabajan
-- sobre este conjunto exacto.
CREATE TEMP TABLE lm_reglas ON COMMIT DROP AS
SELECT ra.id, ra.tecnico_id, ra.ciudad, ra.barrio, ra.tipo_servicio,
       pg_temp.lm_norm_barrio(ra.barrio) AS barrio_norm
FROM reglas_asignacion ra
WHERE pg_temp.lm_norm_texto(ra.ciudad) = 'cali'
  AND pg_temp.lm_norm_barrio(ra.barrio) IN ('marroquin', 'alfonsobonilla');


-- ---------------------------------------------------------------------
-- 1. reglas_asignacion: 'Cali' → 'Los Mangos'
-- ---------------------------------------------------------------------
DO $$
DECLARE
  r          record;
  v_filas    int;
  v_tecnicos int;
  v_barrios  int;
  v_no_tit   int;
  v_detalle  text;
  v_choques  int;
  n          int;
BEGIN
  SELECT count(*), count(DISTINCT tecnico_id), count(DISTINCT barrio_norm),
         count(*) FILTER (WHERE tipo_servicio IS NOT NULL)
    INTO v_filas, v_tecnicos, v_barrios, v_no_tit
  FROM lm_reglas;

  SELECT string_agg(DISTINCT coalesce(t.nombre, '(sin técnico)') || ' [' || l.tecnico_id || ']', ', ')
    INTO v_detalle
  FROM lm_reglas l LEFT JOIN tecnicos t ON t.id = l.tecnico_id;

  RAISE NOTICE 'Paso 1 · reglas_asignacion: % regla(s) en Cali con barrio marroquin/alfonsobonilla; técnico(s): %',
    v_filas, coalesce(v_detalle, '(ninguno)');
  FOR r IN
    SELECT l.id, l.ciudad, l.barrio, l.tipo_servicio, t.nombre
    FROM lm_reglas l LEFT JOIN tecnicos t ON t.id = l.tecnico_id
    ORDER BY l.barrio
  LOOP
    RAISE NOTICE '  se moverá → id=% · ciudad=% · barrio=% · tipo_servicio=% · técnico=%',
      r.id, r.ciudad, r.barrio, coalesce(r.tipo_servicio, 'NULL (titular)'), coalesce(r.nombre, '?');
  END LOOP;

  -- V1.1: exactamente las 4 reglas que movió la Fase 4, con un único técnico.
  IF v_filas <> 4 OR v_tecnicos <> 1 THEN
    RAISE EXCEPTION 'Paso 1 abortado: se esperaban 4 reglas con 1 técnico titular; hay % regla(s) con % técnico(s): %',
      v_filas, v_tecnicos, coalesce(v_detalle, '(ninguno)');
  END IF;

  -- V1.2: los dos barrios presentes (M1 y M2 de cada uno) y todas como titular.
  IF v_barrios <> 2 THEN
    RAISE EXCEPTION 'Paso 1 abortado: las 4 reglas deberían cubrir marroquin y alfonsobonilla; cubren % barrio(s)', v_barrios;
  END IF;
  IF v_no_tit > 0 THEN
    RAISE EXCEPTION 'Paso 1 abortado: % regla(s) tienen tipo_servicio (no son de titular de zona)', v_no_tit;
  END IF;

  -- V1.3: ninguna regla de Los Mangos para esos barrios (idx_regla_especialidad_unica
  -- es (ciudad, barrio, COALESCE(tipo_servicio,''))). Se compara normalizado, que
  -- cubre la coincidencia exacta del índice y además cualquier variante de escritura.
  SELECT count(*),
         string_agg(ra.ciudad || ' / ' || coalesce(ra.barrio, '(null)') || ' [' || ra.id || ']', '; ')
    INTO v_choques, v_detalle
  FROM reglas_asignacion ra
  WHERE pg_temp.lm_norm_texto(ra.ciudad) IN ('losmangos', 'losmangoscali')
    AND pg_temp.lm_norm_barrio(ra.barrio) IN ('marroquin', 'alfonsobonilla');
  IF v_choques > 0 THEN
    RAISE EXCEPTION 'Paso 1 abortado: ya existen % regla(s) de Los Mangos para esos barrios: %', v_choques, v_detalle;
  END IF;

  UPDATE reglas_asignacion SET ciudad = 'Los Mangos'
  WHERE id IN (SELECT id FROM lm_reglas);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 4 THEN
    RAISE EXCEPTION 'Paso 1 abortado: se esperaban 4 reglas actualizadas, fueron %', n;
  END IF;
  RAISE NOTICE 'Paso 1 · OK: % reglas → ciudad = ''Los Mangos''', n;
END $$;


-- ---------------------------------------------------------------------
-- 2. catalogo_barrios: 'Los Mangos - Cali' → 'Los Mangos'
-- ---------------------------------------------------------------------
DO $$
DECLARE
  r          record;
  v_filas    int;
  v_unicos   int;
  v_indices  text;
  v_choques  int;
  v_detalle  text;
  v_lista    text;
  n          int;
BEGIN
  -- V2.1: la única restricción única de la tabla debe ser la PK (ciudad, barrio).
  -- Si hay otra, la verificación V2.3 no bastaría y se aborta.
  SELECT count(*), string_agg(ic.relname || ' (' || pg_get_indexdef(i.indexrelid) || ')', '; ')
    INTO v_unicos, v_indices
  FROM pg_index i
  JOIN pg_class ic ON ic.oid = i.indexrelid
  WHERE i.indrelid = 'public.catalogo_barrios'::regclass AND i.indisunique;
  RAISE NOTICE 'Paso 2 · índices únicos de catalogo_barrios: %', coalesce(v_indices, '(ninguno)');
  IF v_unicos <> 1 OR NOT EXISTS (
       SELECT 1 FROM pg_index i
       WHERE i.indrelid = 'public.catalogo_barrios'::regclass AND i.indisprimary
         AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
              FROM pg_attribute a
              WHERE a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)) = ARRAY['barrio', 'ciudad']) THEN
    RAISE EXCEPTION 'Paso 2 abortado: se esperaba una única restricción única = PK (ciudad, barrio); hay %: %',
      v_unicos, coalesce(v_indices, '(ninguna)');
  END IF;

  SELECT count(*), string_agg(quote_literal(barrio), ', ' ORDER BY barrio)
    INTO v_filas, v_lista
  FROM catalogo_barrios WHERE ciudad = 'Los Mangos - Cali';
  RAISE NOTICE 'Paso 2 · catalogo_barrios: % fila(s) con ciudad ''Los Mangos - Cali''', v_filas;
  FOR r IN SELECT barrio FROM catalogo_barrios WHERE ciudad = 'Los Mangos - Cali' ORDER BY barrio LOOP
    RAISE NOTICE '  se moverá → barrio=%', r.barrio;
  END LOOP;
  RAISE NOTICE '  (para la reversión) barrios movidos: %', coalesce(v_lista, '(ninguno)');

  -- V2.2: las 4 filas que mostró Q5. Desde a27afc4 el alias canoniza a
  -- 'Los Mangos', así que la ingesta ya no crea filas nuevas con 'Los Mangos - Cali'.
  IF v_filas <> 4 THEN
    RAISE EXCEPTION 'Paso 2 abortado: se esperaban 4 filas ''Los Mangos - Cali'' (Q5); hay %', v_filas;
  END IF;

  -- V2.3: choque con la PK. Igualdad exacta de barrio con una fila 'Los Mangos'
  -- existente (p. ej. creada por una carga posterior a a27afc4).
  SELECT count(*), string_agg(a.barrio, ', ')
    INTO v_choques, v_detalle
  FROM catalogo_barrios a
  JOIN catalogo_barrios b ON b.ciudad = 'Los Mangos' AND b.barrio = a.barrio
  WHERE a.ciudad = 'Los Mangos - Cali';
  IF v_choques > 0 THEN
    RAISE EXCEPTION 'Paso 2 abortado: % barrio(s) ya existen con ciudad ''Los Mangos'' (chocaría la PK): %',
      v_choques, v_detalle;
  END IF;

  -- Informativo: misma forma normalizada pero distinta escritura (no viola la PK;
  -- la UI los fusiona con limpiarBarrio).
  FOR r IN
    SELECT a.barrio AS movido, b.barrio AS existente
    FROM catalogo_barrios a
    JOIN catalogo_barrios b
      ON b.ciudad = 'Los Mangos'
     AND pg_temp.lm_norm_barrio(b.barrio) = pg_temp.lm_norm_barrio(a.barrio)
    WHERE a.ciudad = 'Los Mangos - Cali'
  LOOP
    RAISE NOTICE '  aviso: % convivirá con la variante existente % (no se toca)', r.movido, r.existente;
  END LOOP;

  -- Informativo: filas de los 4 barrios con ciudad 'Cali'. NO se tocan.
  FOR r IN
    SELECT ciudad, barrio FROM catalogo_barrios
    WHERE pg_temp.lm_norm_texto(ciudad) = 'cali'
      AND pg_temp.lm_norm_barrio(barrio) IN ('marroquin', 'alfonsobonilla', 'alriomora', 'losnaranjos')
    ORDER BY barrio
  LOOP
    RAISE NOTICE '  en Cali (no se toca): ciudad=% · barrio=%', r.ciudad, r.barrio;
  END LOOP;

  UPDATE catalogo_barrios SET ciudad = 'Los Mangos' WHERE ciudad = 'Los Mangos - Cali';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> v_filas THEN
    RAISE EXCEPTION 'Paso 2 abortado: se esperaban % filas actualizadas, fueron %', v_filas, n;
  END IF;
  RAISE NOTICE 'Paso 2 · OK: % filas → ciudad = ''Los Mangos''', n;
END $$;


-- ---------------------------------------------------------------------
-- 3. tecnicos_ciudades: 'Los Mangos' como ciudad activa del titular
-- ---------------------------------------------------------------------
DO $$
DECLARE
  v_tecnico uuid;
  v_nombre  text;
  v_actual  text;
  v_existe  text;
  v_id      uuid;
BEGIN
  SELECT DISTINCT tecnico_id INTO STRICT v_tecnico FROM lm_reglas;  -- el paso 1 garantizó uno solo
  SELECT nombre INTO v_nombre FROM tecnicos WHERE id = v_tecnico;

  SELECT string_agg(ciudad, ', ' ORDER BY ciudad) INTO v_actual
  FROM tecnicos_ciudades WHERE tecnico_id = v_tecnico;
  RAISE NOTICE 'Paso 3 · tecnicos_ciudades de % [%]: %', coalesce(v_nombre, '?'), v_tecnico, coalesce(v_actual, '(ninguna)');

  -- Ya activa si hay una fila que la app lee como Los Mangos: el nombre canónico
  -- o el alias 'Los Mangos - Cali', en cualquier escritura.
  SELECT string_agg(ciudad, ', ') INTO v_existe
  FROM tecnicos_ciudades
  WHERE tecnico_id = v_tecnico
    AND pg_temp.lm_norm_texto(ciudad) IN ('losmangos', 'losmangoscali');

  IF v_existe IS NOT NULL THEN
    RAISE NOTICE 'Paso 3 · OK: ya tiene Los Mangos activa (%): no se agrega nada', v_existe;
  ELSE
    RAISE NOTICE '  se agregará → (tecnico_id=%, ciudad=''Los Mangos'')', v_tecnico;
    INSERT INTO tecnicos_ciudades (tecnico_id, ciudad)
    VALUES (v_tecnico, 'Los Mangos')
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'Paso 3 abortado: el INSERT no agregó la fila (conflicto inesperado)';
    END IF;
    RAISE NOTICE 'Paso 3 · OK: ciudad activa agregada · id=% (anótalo para la reversión)', v_id;
  END IF;
END $$;


-- ---------------------------------------------------------------------
-- 4. Conteos finales (antes del COMMIT)
-- ---------------------------------------------------------------------
DO $$
DECLARE
  v_tecnico uuid;
  v_reglas  int;
  v_cat     int;
  v_cat_ali int;
  v_activa  int;
BEGIN
  SELECT DISTINCT tecnico_id INTO STRICT v_tecnico FROM lm_reglas;
  SELECT count(*) INTO v_reglas  FROM reglas_asignacion WHERE ciudad = 'Los Mangos';
  SELECT count(*) INTO v_cat     FROM catalogo_barrios  WHERE ciudad = 'Los Mangos';
  SELECT count(*) INTO v_cat_ali FROM catalogo_barrios  WHERE ciudad = 'Los Mangos - Cali';
  SELECT count(*) INTO v_activa  FROM tecnicos_ciudades
   WHERE tecnico_id = v_tecnico AND ciudad = 'Los Mangos';

  RAISE NOTICE 'Paso 4 · después: reglas en ''Los Mangos'' = % · catálogo en ''Los Mangos'' = % (quedan % en ''Los Mangos - Cali'') · ciudad activa ''Los Mangos'' del titular = %',
    v_reglas, v_cat, v_cat_ali, v_activa;

  IF v_cat_ali <> 0 THEN
    RAISE EXCEPTION 'Paso 4 abortado: quedan % filas ''Los Mangos - Cali'' en el catálogo', v_cat_ali;
  END IF;
END $$;

COMMIT;


-- =====================================================================
-- 5. REVERSIÓN (comentada). Deja todo como antes de esta migración.
-- =====================================================================
-- Úsala solo si la migración ya se confirmó (COMMIT). Antes de ejecutarla:
--   · <barrios del paso 2>: pega la lista que imprimió el NOTICE
--     "(para la reversión) barrios movidos". El catálogo de 'Los Mangos'
--     también recibe barrios de cargas nuevas, y solo esa lista distingue
--     los 4 movidos.
--   · <id del paso 3>: pega el id que imprimió "ciudad activa agregada".
--     Si el paso 3 dijo "ya tiene Los Mangos activa", NO borres nada
--     (esa fila existía antes de la migración).
--   · Si desde la UI se crearon reglas de Los Mangos para Marroquín o
--     Alfonso Bonilla, R1 aborta: revísalas antes de revertir.
--
-- BEGIN;
--
-- CREATE OR REPLACE FUNCTION pg_temp.lm_norm_barrio(b text) RETURNS text LANGUAGE sql AS $f$
--   SELECT regexp_replace(
--            lower(translate(
--              coalesce(nullif(btrim(regexp_replace(coalesce(b, ''),
--                       '^[a-zA-Z]{1,4}-?[0-9]{1,3}(\s*-\s*|\s+|-)(?=.+)', '')), ''),
--                       btrim(coalesce(b, ''))),
--              'áéíóúüñàèìòùâêîôûäëïöçÁÉÍÓÚÜÑÀÈÌÒÙÂÊÎÔÛÄËÏÖÇ',
--              'aeiouunaeiouaeiouaeiocAEIOUUNAEIOUAEIOUAEIOC')),
--            '[^a-z0-9]', '', 'g')
-- $f$;
--
-- DO $$
-- DECLARE n int;
-- BEGIN
--   -- R1. Reglas: vuelven a 'Cali' (exactamente 4).
--   UPDATE reglas_asignacion SET ciudad = 'Cali'
--   WHERE ciudad = 'Los Mangos'
--     AND pg_temp.lm_norm_barrio(barrio) IN ('marroquin', 'alfonsobonilla');
--   GET DIAGNOSTICS n = ROW_COUNT;
--   IF n <> 4 THEN RAISE EXCEPTION 'R1: se esperaban 4 reglas, fueron %', n; END IF;
--
--   -- R2. Catálogo: los 4 barrios movidos vuelven a 'Los Mangos - Cali'.
--   UPDATE catalogo_barrios SET ciudad = 'Los Mangos - Cali'
--   WHERE ciudad = 'Los Mangos' AND barrio IN (<barrios del paso 2>);
--   GET DIAGNOSTICS n = ROW_COUNT;
--   IF n <> 4 THEN RAISE EXCEPTION 'R2: se esperaban 4 filas, fueron %', n; END IF;
--
--   -- R3. Ciudad activa agregada por el paso 3 (omitir si no se agregó).
--   DELETE FROM tecnicos_ciudades WHERE id = '<id del paso 3>' AND ciudad = 'Los Mangos';
--   GET DIAGNOSTICS n = ROW_COUNT;
--   IF n <> 1 THEN RAISE EXCEPTION 'R3: se esperaba 1 fila, fueron %', n; END IF;
-- END $$;
--
-- COMMIT;
-- =====================================================================
