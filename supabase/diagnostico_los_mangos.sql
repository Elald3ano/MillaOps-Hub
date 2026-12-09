-- =====================================================================
-- MillaOps Hub — Diagnóstico Los Mangos (SOLO LECTURA: únicamente SELECT)
-- =====================================================================
-- Contexto: "Los Mangos" pasa a ser sucursal propia de cali_sur (antes alias
-- de Cali). La migración de la Fase 4 (migration_fase4_canonizar.sql) movió
-- 4 reglas de 'Los Mangos - Cali' a 'Cali'. Si siguen en 'Cali', ya no cruzan
-- con los servicios nuevos, que ahora llegan con ciudad 'Los Mangos'.
--
-- ⚠️ La comparación en SQL es APROXIMADA: la normalización real vive en
-- src/lib/normalizer.ts (limpiarTexto / limpiarBarrio). Aquí se imita así:
--   ciudad: minúsculas, sin tildes, solo [a-z0-9]
--   barrio: además quita el prefijo de nodo ("M2 ", "JAMD-01 ") como
--           PREFIJO_NODO_REGEX
-- Las tildes se quitan con translate(): no se asume la extensión unaccent.
--
-- Barrios objetivo (forma normalizada):
--   marroquin, alfonsobonilla → la migración de la Fase 4 no registra qué
--     barrios cambió (solo cuenta 4 reglas). Se toman de
--     seed_matriz_completa.sql (líneas 576-580: 'Los Mangos - Cali' con
--     M1/M2 Marroquin y M1/M2 Alfonso Bonilla). Es la fuente probable, no
--     verificada contra la base.
--   alriomora, losnaranjos → del reporte Sigma ("M2 ALRIO MORA", "M1 LOS
--     NARANJOS").
--
-- Ejecutar cada consulta por separado en el SQL Editor de Supabase.
-- =====================================================================


-- Q1. Reglas de Cali en los barrios objetivo, con su técnico titular.
WITH objetivo(barrio_norm, origen) AS (
  VALUES ('marroquin', 'seed Los Mangos'), ('alfonsobonilla', 'seed Los Mangos'),
         ('alriomora', 'reporte Sigma'), ('losnaranjos', 'reporte Sigma')
), r AS (
  SELECT ra.id, ra.tecnico_id, ra.ciudad, ra.barrio, ra.tipo_servicio,
         regexp_replace(translate(lower(btrim(ra.ciudad)), 'áéíóúüñàèìòù', 'aeiouunaeiou'),
                        '[^a-z0-9]', '', 'g') AS ciudad_norm,
         regexp_replace(translate(lower(regexp_replace(btrim(ra.barrio),
                          '^[A-Za-z]{1,4}-?[0-9]{1,3}(\s*-\s*|\s+|-)', '')),
                        'áéíóúüñàèìòù', 'aeiouunaeiou'),
                        '[^a-z0-9]', '', 'g') AS barrio_norm
  FROM reglas_asignacion ra
)
SELECT r.id, r.ciudad, r.barrio, r.tipo_servicio, t.nombre AS tecnico_titular, o.origen
FROM r
JOIN objetivo o ON o.barrio_norm = r.barrio_norm
LEFT JOIN tecnicos t ON t.id = r.tecnico_id
WHERE r.ciudad_norm = 'cali'
ORDER BY r.barrio, tecnico_titular;


-- Q2. ¿Hay servicios de Cali en esos barrios en la línea base de cali_sur?
--     (detecta barrios homónimos: mismo nombre en Cali y en Los Mangos).
--     Si la línea base cambió desde el 30-nov, sustituye la condición del lote por:
--       sv.lote_id = (SELECT id FROM lotes_carga
--                      WHERE distrito = 'cali_sur' AND es_linea_base = TRUE)
WITH objetivo(barrio_norm, origen) AS (
  VALUES ('marroquin', 'seed Los Mangos'), ('alfonsobonilla', 'seed Los Mangos'),
         ('alriomora', 'reporte Sigma'), ('losnaranjos', 'reporte Sigma')
), s AS (
  SELECT sv.barrio, sv.tecnico_id,
         regexp_replace(translate(lower(btrim(sv.ciudad)), 'áéíóúüñàèìòù', 'aeiouunaeiou'),
                        '[^a-z0-9]', '', 'g') AS ciudad_norm,
         regexp_replace(translate(lower(regexp_replace(btrim(sv.barrio),
                          '^[A-Za-z]{1,4}-?[0-9]{1,3}(\s*-\s*|\s+|-)', '')),
                        'áéíóúüñàèìòù', 'aeiouunaeiou'),
                        '[^a-z0-9]', '', 'g') AS barrio_norm
  FROM servicios sv
  WHERE sv.lote_id = '865f8dd3-3ece-40dd-abd0-3f66728d1d6b'
)
SELECT s.barrio, o.origen, count(*) AS servicios, count(s.tecnico_id) AS asignados
FROM s
JOIN objetivo o ON o.barrio_norm = s.barrio_norm
WHERE s.ciudad_norm = 'cali'
GROUP BY s.barrio, o.origen
ORDER BY s.barrio;


-- Q3. catalogo_barrios: filas de Cali con esos barrios y filas con "mangos".
WITH objetivo(barrio_norm, origen) AS (
  VALUES ('marroquin', 'seed Los Mangos'), ('alfonsobonilla', 'seed Los Mangos'),
         ('alriomora', 'reporte Sigma'), ('losnaranjos', 'reporte Sigma')
), c AS (
  SELECT cb.ciudad, cb.barrio,
         regexp_replace(translate(lower(btrim(cb.ciudad)), 'áéíóúüñàèìòù', 'aeiouunaeiou'),
                        '[^a-z0-9]', '', 'g') AS ciudad_norm,
         regexp_replace(translate(lower(regexp_replace(btrim(cb.barrio),
                          '^[A-Za-z]{1,4}-?[0-9]{1,3}(\s*-\s*|\s+|-)', '')),
                        'áéíóúüñàèìòù', 'aeiouunaeiou'),
                        '[^a-z0-9]', '', 'g') AS barrio_norm
  FROM catalogo_barrios cb
)
SELECT c.ciudad, c.barrio, 'barrio objetivo en Cali' AS motivo
FROM c
JOIN objetivo o ON o.barrio_norm = c.barrio_norm
WHERE c.ciudad_norm = 'cali'
UNION ALL
SELECT c.ciudad, c.barrio, 'contiene "mangos"' AS motivo
FROM c
WHERE c.ciudad ILIKE '%mangos%' OR c.barrio ILIKE '%mangos%'
ORDER BY motivo, ciudad, barrio;


-- Q4. tecnicos_ciudades de los titulares de Q1.
WITH objetivo(barrio_norm) AS (
  VALUES ('marroquin'), ('alfonsobonilla'), ('alriomora'), ('losnaranjos')
), titulares AS (
  SELECT DISTINCT ra.tecnico_id
  FROM reglas_asignacion ra
  JOIN objetivo o
    ON o.barrio_norm = regexp_replace(translate(lower(regexp_replace(btrim(ra.barrio),
                          '^[A-Za-z]{1,4}-?[0-9]{1,3}(\s*-\s*|\s+|-)', '')),
                        'áéíóúüñàèìòù', 'aeiouunaeiou'),
                        '[^a-z0-9]', '', 'g')
  WHERE regexp_replace(translate(lower(btrim(ra.ciudad)), 'áéíóúüñàèìòù', 'aeiouunaeiou'),
                       '[^a-z0-9]', '', 'g') = 'cali'
)
SELECT tc.tecnico_id, t.nombre AS tecnico, tc.ciudad
FROM tecnicos_ciudades tc
JOIN titulares ti ON ti.tecnico_id = tc.tecnico_id
LEFT JOIN tecnicos t ON t.id = tc.tecnico_id
ORDER BY tecnico, tc.ciudad;


-- Q5. Cualquier fila con "mangos" en la columna ciudad.
SELECT 'reglas_asignacion' AS tabla, ciudad, count(*) AS filas
FROM reglas_asignacion WHERE ciudad ILIKE '%mangos%' GROUP BY ciudad
UNION ALL
SELECT 'catalogo_barrios', ciudad, count(*)
FROM catalogo_barrios WHERE ciudad ILIKE '%mangos%' GROUP BY ciudad
UNION ALL
SELECT 'tecnicos_ciudades', ciudad, count(*)
FROM tecnicos_ciudades WHERE ciudad ILIKE '%mangos%' GROUP BY ciudad
UNION ALL
SELECT 'servicios', ciudad, count(*)
FROM servicios WHERE ciudad ILIKE '%mangos%' GROUP BY ciudad
ORDER BY tabla, ciudad;
