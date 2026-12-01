-- =====================================================================
-- MillaOps Hub — Seed de categorías de servicios (PLANTILLA, sin datos)
-- =====================================================================
-- Estado: PLANTILLA. Este archivo NO contiene filas de categorías ni de mapeo.
--
-- Por qué no tiene datos:
--   El repositorio no contiene ni el DDL ni los datos de `categorias_servicios`
--   ni de `mapeo_servicios` (ningún archivo de supabase/ los crea ni los inserta).
--   Los valores vivos existen solo en la base de Supabase, así que NO se escriben
--   a mano aquí: se generan desde la base con un SELECT de solo lectura.
--
-- Cómo completarlo:
--   1. En el SQL Editor de Supabase ejecuta SOLO los SELECT de la sección A
--      (son de lectura). Cada uno devuelve una sentencia INSERT en una celda.
--   2. Copia el texto completo de cada celda y pégalo en la sección B, entre
--      BEGIN y COMMIT. Primero el INSERT de categorias_servicios (mapeo_servicios
--      depende de sus ids mediante la clave foránea categoria_id).
--   3. Revisa el resultado y ejecuta el archivo en el SQL Editor.
--
-- Idempotencia: los INSERT usan ON CONFLICT DO NOTHING. Volver a ejecutarlo no
-- duplica filas ni cambia las existentes.
--
-- Estructura de las tablas (según src/types/database.ts):
--   categorias_servicios: id UUID PK · nombre TEXT · modulo_destino TEXT ·
--                         color TEXT · activo_despacho BOOLEAN · created_at TIMESTAMPTZ
--   mapeo_servicios:      tipo_solicitud TEXT PK natural · categoria_id UUID FK ·
--                         updated_at TIMESTAMPTZ
--
-- Conteos esperados (dato DOCUMENTADO en ARCHITECTURE.md §2.6, no verificado
-- desde el repositorio): 4 categorías y 126 tipos de solicitud mapeados.
-- =====================================================================

-- =====================================================================
-- A. SELECT de solo lectura: generan los INSERT (ejecutar en el editor)
-- =====================================================================

-- A.1  categorias_servicios
-- SELECT 'INSERT INTO public.categorias_servicios (id, nombre, modulo_destino, color, activo_despacho, created_at) VALUES '
--        || string_agg(format('(%L, %L, %L, %L, %L, %L)', id, nombre, modulo_destino, color, activo_despacho, created_at), ', ' ORDER BY nombre)
--        || ' ON CONFLICT (id) DO NOTHING;' AS sql
-- FROM public.categorias_servicios;

-- A.2  mapeo_servicios
-- SELECT 'INSERT INTO public.mapeo_servicios (tipo_solicitud, categoria_id, updated_at) VALUES '
--        || string_agg(format('(%L, %L, %L)', tipo_solicitud, categoria_id, updated_at), ', ' ORDER BY tipo_solicitud)
--        || ' ON CONFLICT (tipo_solicitud) DO NOTHING;' AS sql
-- FROM public.mapeo_servicios;

-- =====================================================================
-- B. Inserciones (pegar aquí el resultado de A.1 y A.2)
-- =====================================================================
BEGIN;

-- [pendiente] INSERT generado por A.1 (categorias_servicios)

-- [pendiente] INSERT generado por A.2 (mapeo_servicios)

COMMIT;
