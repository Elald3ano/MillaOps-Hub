# MillaOps Hub — Dossier de Control Arquitectónico

> **Autor:** Daniel Córdoba — Asistente Técnico Distrital · GitHub: [@elald3ano](https://github.com/elald3ano)
>
> **Subtítulo oficial:** *Seguimiento de Servicios Última Milla*.
> Documento de referencia del estado **real** del software, generado por inspección directa del
> código y verificación de la base de datos en Supabase.
>
> **Fecha de control:** 1 de noviembre de 2026 · **Cierre formal de Fase 2** ·
> **Última revisión:** 30 de noviembre de 2026 (Fase 5, documentación del estado vigente)
> **Stack:** React 19.3 · TypeScript ~6.0 · Vite 8.3 · Tailwind CSS v4.3 · Supabase JS 2.118

Este dossier es la fuente de verdad para cualquier capa de negocio nueva. Toda lógica adicional
debe respetar las **5 invariantes** descritas al final (sección 4).

---

## 1. Modelo de Datos y Estado en Supabase

### 1.1 Tablas vivas y esquemas

El esquema se define en `supabase/schema.sql` (script idempotente) y se amplía con migraciones
incrementales en `supabase/migration_*.sql`.

#### `tecnicos` — Técnicos disponibles para asignación

| Columna       | Tipo        | Restricciones                                              |
|---------------|-------------|------------------------------------------------------------|
| `id`          | UUID        | PK, `gen_random_uuid()`                                     |
| `nombre`      | TEXT        | NOT NULL                                                    |
| `telefono`    | TEXT        | nullable                                                    |
| `documento`   | TEXT        | nullable (cédula del técnico; **no existe** campo `cedula`) |
| `activo`      | BOOLEAN     | NOT NULL DEFAULT `TRUE`                                     |
| `created_at`  | TIMESTAMPTZ | NOT NULL DEFAULT `now()`                                    |
| `rol`         | TEXT        | nullable · CHECK `(rol IS NULL OR rol IN ('operador','patrulla'))` |
| `placa`       | TEXT        | nullable                                                    |
| `patrulla_id` | UUID        | nullable · FK → `tecnicos(id)` **ON DELETE SET NULL** · CHECK `patrulla_id <> id` |
| `distrito`    | TEXT        | NOT NULL DEFAULT `'cali_sur'` (`migration_distrito.sql`) · distrito al que pertenece el técnico |

**10 columnas vivas en total** (9 del esquema base más `distrito`). Índices: `idx_tecnicos_nombre` (único, creado por el seed, garantiza
que `asegurarTecnicos` no duplique técnicos por nombre), `idx_tecnicos_rol` (clasificación de
células) e `idx_tecnicos_patrulla_id` (carga por patrulla).

#### Modelo de Células Territoriales

Dos roles conviven en `tecnicos.rol`:

- **`operador`** — titular de barrio: es el dueño general (P2, `tipo_servicio = NULL`). Sus reglas
  en `reglas_asignacion` definen su territorio.
- **`patrulla`** — solo supervisa: **no tiene reglas propias**. Su carga es la **unión de los
  barrios de sus operadores**, resuelta vía `tecnicos.patrulla_id` (los operadores apuntan a la
  patrulla con `patrulla_id`).

Los **36 técnicos actuales** tienen `rol = NULL` (sin clasificar) hasta la Fase 2; el motor de
asignación los sigue tratando como dueños generales según sus reglas existentes. `placa` y
`patrulla_id` también están en NULL hasta esa clasificación.

#### `reglas_asignacion` — Matriz de asignación (ciudad/barrio/servicio → técnico)

| Columna         | Tipo        | Restricciones                                        |
|-----------------|-------------|------------------------------------------------------|
| `id`            | UUID        | PK, `gen_random_uuid()`                              |
| `tecnico_id`    | UUID        | FK → `tecnicos(id)` **ON DELETE CASCADE**            |
| `ciudad`        | TEXT        | NOT NULL                                             |
| `barrio`        | TEXT        | nullable                                             |
| `tipo_servicio` | TEXT        | nullable                                             |
| `prioridad`     | INTEGER     | NOT NULL DEFAULT `1` (1=Ciudad+Barrio+Servicio · 2=Ciudad+Barrio · 3=Solo Ciudad [obsoleto]) |
| `created_at`    | TIMESTAMPTZ | NOT NULL DEFAULT `now()`                             |

Índices relevantes:

- `idx_reglas_busqueda ON reglas_asignacion (ciudad, barrio, tipo_servicio)` — búsqueda en matriz.
- `idx_reglas_unica ON reglas_asignacion (tecnico_id, ciudad, COALESCE(barrio,''), COALESCE(tipo_servicio,''))`
  — índice único de **idempotencia** del seed.
- `idx_regla_especialidad_unica ON reglas_asignacion (ciudad, barrio, COALESCE(tipo_servicio, ''))`
  — índice único que materializa la **coexistencia jerárquica**: una sola regla general
  (`tipo_servicio = NULL → ''`) por `(ciudad, barrio)` y una regla flotante por cada
  `(ciudad, barrio, tipo_servicio)`. ⚠️ **Migración pendiente**
  (`supabase/migration_flotantes.sql`); reemplaza el índice obsoleto `idx_regla_ciudad_barrio_unica`.

#### `lotes_carga` — Lotes/cortes de importación

| Columna          | Tipo        | Restricciones                        |
|------------------|-------------|--------------------------------------|
| `id`             | UUID        | PK, `gen_random_uuid()`              |
| `nombre`         | TEXT        | NOT NULL                             |
| `fecha_corte`    | TIMESTAMPTZ | NOT NULL                             |
| `es_linea_base`  | BOOLEAN     | NOT NULL DEFAULT `FALSE`             |
| `total_servicios`| INTEGER     | NOT NULL DEFAULT `0`                 |
| `created_at`     | TIMESTAMPTZ | NOT NULL DEFAULT `now()`             |

- Columna `distrito TEXT NOT NULL DEFAULT 'cali_sur'` (`migration_distrito.sql`).
- Índice único parcial `idx_unico_lote_linea_base_distrito ON lotes_carga (distrito) WHERE es_linea_base = TRUE`
  — garantiza **un solo despacho activo por distrito**. Sustituyó al índice global
  `idx_unico_lote_linea_base`. `getServiciosActivos(distrito)` filtra `es_linea_base = TRUE` y el distrito.

#### `servicios` — Órdenes importadas por lote

| Columna            | Tipo        | Restricciones                                        |
|--------------------|-------------|------------------------------------------------------|
| `id`               | UUID        | PK, `gen_random_uuid()`                              |
| `lote_id`          | UUID        | FK → `lotes_carga(id)` **ON DELETE CASCADE**         |
| `numero_orden`     | TEXT        | NOT NULL  (columna Sigma "Servicio")                 |
| `ciudad`           | TEXT        | NOT NULL  (columna Sigma "Sucursal")                 |
| `barrio`           | TEXT        | NOT NULL  (columna Sigma "Barrio")                   |
| `direccion`        | TEXT        | nullable  (columna Sigma "Dirección")                |
| `tipo_servicio`    | TEXT        | NOT NULL  (columna Sigma "Tipo de solicitud")        |
| `nombre_cliente`   | TEXT        | nullable  (columna Sigma "Nombre")                   |
| `telefono_cliente` | TEXT        | nullable  (columna Sigma "Teléfono")                 |
| `referencia_pago`  | TEXT        | nullable  (columna Sigma "Referencia de pago")       |
| `identificacion`   | TEXT        | nullable  (columna Sigma "Identificación")           |
| `estado_sigma`     | TEXT        | nullable  (columna Sigma "Estado en Sigma")          |
| `fecha_creacion`   | TIMESTAMPTZ | NOT NULL  (columna Sigma "Fecha de creación")        |
| `dias_antiguedad`  | INTEGER     | NOT NULL DEFAULT `0` (columna Sigma "Días abierta")  |
| `tecnico_id`       | UUID        | FK → `tecnicos(id)` **ON DELETE SET NULL**           |
| `estado`           | TEXT        | NOT NULL DEFAULT `'ABIERTO'` CHECK (`ABIERTO`/`CERRADO`) |
| `created_at`       | TIMESTAMPTZ | NOT NULL DEFAULT `now()`                             |

Índices: `idx_servicios_numero_orden` (diff), `idx_servicios_lote_estado` (filtrado),
`idx_servicios_tecnico_id` (asignación).

#### `tecnicos_ciudades` — Ciudades activas por técnico (Gestión Territorial)

`(tecnico_id, ciudad)` con `UNIQUE (tecnico_id, ciudad)` e índice por `tecnico_id`.
✅ **Migración aplicada** (`supabase/migration_tecnicos_ciudades.sql`). `getCiudadesActivas()`
la lee de forma defensiva: si la tabla no existe, devuelve `{}` y registra un `console.warn`.

#### `auditorias_cierres` — Histórico multiusuario de Auditoría de Cierres

| Columna                  | Tipo        | Restricciones                                        |
|--------------------------|-------------|------------------------------------------------------|
| `id`                     | UUID        | PK, `gen_random_uuid()`                              |
| `nombre_archivo_anterior`| TEXT        | NOT NULL                                             |
| `fecha_corte_anterior`   | TIMESTAMPTZ | NOT NULL                                             |
| `nombre_archivo_actual`  | TEXT        | NOT NULL                                             |
| `fecha_corte_actual`     | TIMESTAMPTZ | NOT NULL DEFAULT `now()`                             |
| `total_cerrados`         | INTEGER     | NOT NULL DEFAULT `0`                                 |
| `total_nuevos`           | INTEGER     | NOT NULL DEFAULT `0`                                 |
| `datos_resultado`        | JSONB       | NOT NULL  (objeto `ResultadoCierres` completo)       |
| `creado_por`             | TEXT        | DEFAULT `'Daniel Córdoba'`                           |
| `created_at`             | TIMESTAMPTZ | DEFAULT `now()`                                      |

- Índice `idx_auditorias_fecha ON auditorias_cierres (created_at DESC)` para la última en O(1).
- ✅ **Migración aplicada** (`supabase/migration_auditorias_cierres.sql`).
- `guardarAuditoriaCierres()` / `getUltimaAuditoriaCierres()` hidratan la UI tras F5 y entre
  usuarios (persistencia multiusuario).

#### `categorias_servicios` — Categorías de intake del Centro de Mando

| Columna           | Tipo        | Restricciones                          |
|-------------------|-------------|----------------------------------------|
| `id`              | UUID        | PK, `gen_random_uuid()`                |
| `nombre`          | TEXT        | NOT NULL                               |
| `modulo_destino`  | TEXT        | NOT NULL (`centro_mando`, …)           |
| `color`           | TEXT        | NOT NULL DEFAULT `'#6b7280'` (hex)     |
| `activo_despacho` | BOOLEAN     | NOT NULL DEFAULT `TRUE`                |
| `created_at`      | TIMESTAMPTZ | NOT NULL DEFAULT `now()`               |

> **Según la documentación previa; pendiente de verificar contra la base con el SELECT de
> `supabase/seed_categorias.sql`.** No hay datos de esta tabla en el repositorio.

Seed documentado (4 filas, no verificado): **Servicios Técnicos** (`activo_despacho = TRUE`,
`#10b981`, 24 tipos despachables), **Instalaciones y Traslados** (`FALSE`, `#3b82f6`, 18),
**Desconexiones y Retiros** (`FALSE`, `#f59e0b`, 62) y **Excluidos / Administrativos** (`FALSE`,
`#6b7280`, 22).

#### `mapeo_servicios` — Tipo de solicitud → categoría

| Columna          | Tipo        | Restricciones                                        |
|------------------|-------------|------------------------------------------------------|
| `tipo_solicitud` | TEXT        | **PK natural** (no existe columna `id`)              |
| `categoria_id`   | UUID        | NOT NULL · FK → `categorias_servicios(id)`           |
| `updated_at`     | TIMESTAMPTZ | NOT NULL DEFAULT `now()`                             |

126 filas documentadas (**según la documentación previa; pendiente de verificar contra la base con
el SELECT de `supabase/seed_categorias.sql`**). `actualizarCategoriaServicio()` hace `upsert` con
`{ onConflict: 'tipo_solicitud' }`, de modo que un tipo nuevo se mapea sin migración previa.

#### Políticas RLS (Row Level Security)

Modelo **permisivo** (SPA estática en GitHub Pages): todas las tablas habilitan RLS con políticas
`FOR ALL TO anon, authenticated USING (TRUE) WITH CHECK (TRUE)`. Entorno operativo interno; sin
restricciones de fila por rol.

### 1.2 Estado de migraciones SQL (`supabase/`)

| Archivo                              | Estado        | Nota                                                        |
|--------------------------------------|---------------|-------------------------------------------------------------|
| `schema.sql`                         | base          | esquema + RLS + seed demo (idempotente)                     |
| `seed_matriz_completa.sql`           | base          | 30 técnicos + reglas (idempotente, `ON CONFLICT DO NOTHING`)|
| `migration_flotantes.sql`            | ⚠️ pendiente  | `idx_regla_especialidad_unica` (coexistencia P1/P2 a nivel DB); el índice no se pudo verificar por REST |
| `migration_tecnicos_ciudades.sql`    | ✅ aplicada   | tabla `tecnicos_ciudades`                                    |
| `migration_auditorias_cierres.sql`   | ✅ aplicada   | tabla `auditorias_cierres` (persistencia multiusuario)       |
| `migration_toro_foronda.sql`         | ✅ aplicada   | cobertura Foronda en "Toro Valle" + "La Union Valle"         |
| `migration_distrito.sql`             | ✅ aplicada   | `tecnicos.distrito`, `lotes_carga.distrito`, `idx_unico_lote_linea_base_distrito` |
| `migration_linea_base_atomica.sql`   | ✅ aplicada   | RPC `activar_linea_base` + `auditorias_cierres.distrito`     |
| `migration_fase4_canonizar.sql`      | ✅ aplicada   | canoniza "Los Mangos - Cali" → Cali, borra duplicado Buenaventura y filas de Medellín |
| `migration_catalogo_barrios.sql`     | sin registro  | tabla `catalogo_barrios (ciudad, barrio)` PK compuesta: catálogo maestro de barrios que nunca se borra |
| `migration_recuperar_barrios_huerfanos.sql` | sin registro | rellena `catalogo_barrios` con los barrios de `reglas_asignacion` y `servicios`, y la semilla de Roldanillo y Poblado Valle. **Requiere** `migration_catalogo_barrios.sql` antes |
| `migration_novedades_instalaciones.sql` | sin registro | tabla `novedades_instalaciones` (`orden_id` PK: una novedad vigente por orden; tipos de bloqueo con CHECK) |
| `migration_servicios_instalaciones.sql` | sin registro | tabla `servicios_instalaciones`: reemplazo total en cada carga del silo de instalaciones |
| `migration_servicios_cierres.sql`    | sin registro  | tabla `servicios_cierres` (incluye `fecha_cierre` y `tecnico_cierre`): ventana deslizante de 7 días |
| `migration_tecnico_documento.sql`    | redundante    | columna `documento` ya presente en `schema.sql`              |
| `migration_sigma_fields.sql`         | redundante    | columnas de cliente ya presentes en `schema.sql`             |

> **"sin registro"** significa que el SQL está en el repositorio y su propósito está documentado en
> su cabecera, pero el repositorio no registra si ya se ejecutó en Supabase. Confírmalo en el
> editor antes de depender de ellas. No hay SQL en el repositorio para las categorías de servicios
> (`categorias_servicios`, `mapeo_servicios`): ver `supabase/seed_categorias.sql`.

Las columnas `documento`, `rol`, `placa` y `patrulla_id` de `tecnicos` **ya existen** en la base
viva (verificado contra la tabla real), por lo que no requieren migración incremental.

---

## 2. Motor de Ingesta y Reglas de Negocio Territoriales

### 2.1 Filtro de Jurisdicción — `src/config/distritos.ts` (Fase 4)

> `src/lib/zonasPermitidas.ts` (lista blanca fija en Cali) se **retiró** en la Fase 4. La
> jurisdicción se lee del **distrito activo** en el registro central.

Cada distrito (`cali_sur`: 29 sucursales; `eje`: 29) declara `sucursales`, `aliases` y
`excluidas` (Villa Rica en `cali_sur`). El registro valida al cargar que ninguna ciudad o alias
pertenezca a dos distritos.

| Función | Uso |
|---|---|
| `canonicaGlobal(ciudad)` | Canónica en cualquier distrito (`''` si no registrada). Antes de **escribir** reglas, ciudades activas y catálogo. |
| `canonicaEnDistrito(ciudad, d)` / `esCiudadDeDistrito` | Vistas, filtros y parser del distrito activo. |
| `claveCiudadEnDistrito` / `claveBarrioEnDistrito` | Claves `${limpiarTexto(canónica)}\|${limpiarBarrio(barrio)}`. |
| `ciudadExcluidaEn(ciudad, d)` | Separa exclusiones por configuración (línea neutra) de filas ajenas (⚠️ ignoradas). |

Cambios de la Fase 4:
- **Lecturas por distrito:** `getTecnicos`, `getReglas` (por distrito del técnico),
  `getCiudadesActivas`, `getCatalogoBarrios`, servicios, silos y auditorías.
- **Escrituras validadas:** `crearTecnico`/`asegurarTecnicos` escriben `tecnicos.distrito`;
  una patrulla de otro distrito se rechaza; `asignarCuadrilla`, `importarMatrizDesdeExcel`
  (todo o nada), `guardarCiudadesActivasTecnico` y `sincronizarCatalogoBarrios` canonizan y
  rechazan ciudades no registradas o de otro distrito sin escribir.
- **Vistas:** Centro de Mando, Gestión Territorial, Cierres Técnicos, Auditoría
  (`calcularCierres(..., distrito)`) y PDF ("Consolidado {distrito}") usan el distrito activo.
- **Previsualización:** `previsualizarIntake` (sin persistencia) en `DistritoEnPreparacion`
  muestra por ciudad las órdenes sin asignar de un distrito aún bloqueado en `faseIntake.ts`.

**Distrito activo.** `SelectorDistrito` (cabecera de `App.tsx`) cambia el distrito a través de
`DistritoProvider` (`src/context/DistritoProvider.tsx`). La elección se guarda en `localStorage`
con la clave `millaops.distritoActivo`. Los distritos con carga habilitada se controlan desde
`src/config/faseIntake.ts`; un distrito fuera de ese conjunto muestra `DistritoEnPreparacion`.
No hay login ni roles de usuario: quien abre la app opera sobre el distrito que tiene seleccionado.

**Protección de escrituras.** Las guardas de `supabaseService.ts` validan el distrito antes de
escribir:
- `ciudadCanonicaDelDistrito` lanza un error si la ciudad no está registrada o pertenece a otro
  distrito.
- `leerDistritoDeTecnico` y `validarPatrullaDelDistrito` impiden asignar un técnico o una
  patrulla de otro distrito.
- `importarMatrizDesdeExcel` es todo o nada: si una fila se rechaza, no se escribe ninguna.


### 2.2 Parser de Excel — `src/services/excelParser.ts`

Lee el reporte Sigma (formato maestro unificado de **15 columnas**) y produce `ServicioNuevo[]`.

Columnas mapeadas: `Sucursal`→`ciudad` · `Tipo de solicitud`→`tipo_servicio` ·
`Servicio`→`numero_orden` · `Referencia de pago` · `Nombre`→`nombre_cliente` · `Identificación` ·
`Dirección` · `Barrio` · `Teléfono` · `Días abierta`→`dias_antiguedad` · `Fecha de creación` ·
`Estado en Sigma` · `Fecha de cierre`→`fecha_cierre` · `Técnico`→`tecnico_sigma`.
La columna `¿De dónde sale el técnico?` se ignora a propósito.

#### Bifurcación abiertas / cerradas

`parseServiciosSigma(file, ciudadFiltro?)` devuelve `{ abiertos, cerrados }` clasificando por
`Estado en Sigma` con `clasificarEstadoSigma` (insensible a mayúsculas/espacios):

| Estado en Sigma | Destino |
|---|---|
| `Nueva`, `Pendiente`, vacío o desconocido | **abiertos** → despacho activo (Supabase) |
| `Cerrada` / `Cerrado` | **cerrados** → solo memoria React (`serviciosCerrados`) |

- Las órdenes **cerradas completas NO se persisten en Supabase**: viven solo en `serviciosCerrados`
  (memoria de React) para la Auditoría de Cierres, y se pierden al recargar.
- Solo la ventana de **7 días** de cierres técnicos sí se persiste, en `servicios_cierres`
  (`reemplazarCierresRecientes`; ver `migration_servicios_cierres.sql`).
- `tecnico_sigma` es **informativo**: el motor de asignación territorial sigue calculando
  `tecnico_id` vía matriz P1/P2. Para las cerradas, la columna `Técnico` identifica quién liquidó.
- El insert de `reemplazarServiciosActivos` construye explícitamente las columnas de la tabla y
  **excluye** `tecnico_sigma` y `fecha_cierre` (no existen en el esquema de `servicios`).
- `parseServiciosExcel(file, ciudadFiltro?)` se conserva como wrapper retrocompatible que devuelve
  `[...abiertos, ...cerrados]`, usado por la Auditoría de Cierres (necesita el universo completo).

### 2.3 Normalizador y Motor de Asignación

#### `limpiarTexto` — `src/lib/normalizer.ts` (fuente única de verdad)

```
lowercase → normalize('NFD') → quitar tildes [\u0300-\u036f] → [^a-z0-9] → trim
```

Determinista: conserva códigos de zona legítimos (`"C1" → "c1"`).

#### `limpiarPrefijoNodo` y `limpiarBarrio` — fusión de nodos comerciales

`limpiarPrefijoNodo(barrio)` elimina el prefijo de nodo comercial de Sigma (1–4 letras + guion
opcional + 1–3 dígitos + separador): `"JAMD-01 VILLA TATIANA" → "VILLA TATIANA"`,
`"BV06 - El Jardin" → "El Jardin"`. Un barrio sin prefijo queda intacto (`"12 DE OCTUBRE"`).

`limpiarBarrio(barrio) = limpiarTexto(limpiarPrefijoNodo(barrio))` **fusiona variantes de nodo
dentro de la misma ciudad**: `"JAMD-01 VILLA TATIANA"` y `"JAMD-02 Villa Tatiana"` producen la
clave `"villatatiana"`. No viola el namespace geográfico porque la **ciudad sigue siendo el prefijo
obligatorio** (`limpiarTexto(ciudad)|…`).

#### Motor de cascada — `src/services/assignmentEngine.ts`

`aplicarMatrizAsignacion(servicios, reglas)` resuelve en orden estricto (primera coincidencia gana):

| Prioridad | Clave de cruce | Resultado |
|-----------|----------------|-----------|
| **P1**    | `ciudad\|barrio\|servicio` | Técnico **Flotante** (Moto) |
| **P2**    | `ciudad\|barrio`           | Técnico **General / Carro** |
| *(fallback)* | —                       | `null` (**sin asignar**)   |

- El fallback **Prioridad 3 (solo ciudad)** fue eliminado: una orden sin dueño de barrio ni
  servicio específico queda **sin asignar**, nunca absorbida por una regla genérica.
- `calcularPrioridad()`: `1` (tres campos), `2` (ciudad+barrio), `3` (solo ciudad, ignorado).

#### Coexistencia Jerárquica (General + Flotante) — ⚠️ legacy

> **Retirado de la interfaz (30 nov 2026).** Ver invariante 3 (Células Territoriales): el Operador
> de Zona es titular del 100% de los servicios de sus barrios. Lo siguiente describe el
> comportamiento histórico que el motor conserva solo para reglas legacy.

Un barrio convive entre **1 Técnico General (Carro)** (`prioridad = 2`, `tipo_servicio = NULL`) y
**N Técnicos Flotantes (Moto)** (una regla `prioridad = 1` por `tipo_servicio`). La cascada P1 → P2
garantiza que el flotante **intercepta** antes que el dueño territorial.

`asignarCuadrilla(tecnicoId, ciudad, config)` (`supabaseService.ts`):
borra reglas previas del técnico en la ciudad → traspasa la P2 de otros técnicos en los barrios
seleccionados (solo modalidad general) → inserta las reglas nuevas → re-aplica la matriz.

### 2.4 Lectura Paginada — `leerTodasLasFilas`

`leerTodasLasFilas<T>()` pagina con `.range()` + `.order('id')` y une todas las páginas. PostgREST
trunca a **1.000 filas** por defecto; la helper cubre `getReglas()`, `getServiciosActivos()`,
`reasignarServiciosActivos()` y `getCiudadesActivas()`. (`getTecnicos()` y `asegurarTecnicos()`
usan `select` simple: el universo de técnicos es ~33 registros, muy por debajo del límite.)

### 2.5 Semáforo SLA — `src/lib/sla.ts`

| Nivel | Condición | Color |
|-------|-----------|-------|
| 🟢 verde (al día) | `dias <= 1` | esmeralda sólido |
| 🟡 amarillo (atención) | `dias === 2` | amarillo + texto oscuro |
| 🔴 rojo (crítico) | `dias >= 3` | carmesí sólido |

`esCritica(d) = d >= 3` · `conRetraso(d) = d >= 2` (filtro de planilla PDF, `UMBRAL_RETRASO = 2`).
`clasificarSla()` + `SLA_BADGE_CLASSES` alimentan el bloque sólido de la tabla y el coloreado PDF.

### 2.6 Categorización de Servicios (Intake)

Clasificación previa al motor de asignación, persistida en `categorias_servicios` (4 categorías,
según la documentación previa; pendiente de verificar contra la base con el SELECT de
`supabase/seed_categorias.sql`) y `mapeo_servicios` (126 tipos de solicitud, con la misma
salvedad). El cruce se hace con `limpiarTexto(tipo_solicitud)`.

#### Regla de Oro — Fail-Open

| Situación | Comportamiento |
|---|---|
| Mapeado a categoría con `activo_despacho = TRUE` | **Entra** al despacho (asignación + persistencia). |
| Mapeado a categoría con `activo_despacho = FALSE` | **Se omite** del despacho (cuenta como `omitidas por categoría`). |
| **Sin mapeo** ("Sin Clasificar") | **Entra** al despacho y se reporta en la alerta ámbar de la UI. |

- Si **todas** las órdenes abiertas caen en categorías excluidas, el intake corta **antes** de
  `reemplazarServiciosActivos` (que empieza borrando los lotes) y notifica el error: el despacho
  vigente nunca se destruye.
- `obtenerTiposNoDespachables()` devuelve un `Set` con solo las claves excluidas (O(1) por orden).

#### UI — `CategorizacionServicios.tsx` + `GestionTerritorial.tsx`

Gestión Territorial tiene dos sub-pestañas: **Directorio de Técnicos** (`DirectorioTecnicos`) y
**Categorías de Servicios** (`CategorizacionServicios`). Con un técnico seleccionado se muestra
`DetalleTecnicoTerritorio` sin sub-navegación. La vista de categorías renderiza tarjetas por
categoría con su color, conteo y badge de `activo_despacho`, buscador global, un `<select>` por
tipo para reasignar en caliente (`upsert` inmediato) y la alerta ámbar de tipos sin clasificar.

---

### 2.7 Capa de intake — `src/services/intake/`

Contrato de la **entrada de datos** del Hub, en tres archivos:

| Archivo | Responsabilidad |
|---|---|
| `fuente.ts` | Interfaz `FuenteIntake`, `ContextoIntake` (distrito activo y tipos de instalaciones y cierres), `LoteIntake` y `ExclusionesConfig`. |
| `fuenteArchivoSigma.ts` | Implementación actual: lee el reporte de Sigma (.xlsx o .csv) y devuelve solo órdenes del distrito. |
| `ejecutarIntake.ts` | Orquestador. `ejecutarIntake` persiste despacho, instalaciones y cierres. `previsualizarIntake` usa el mismo paso compartido, pero no escribe nada. |

Flujo: fuente → clasificación por categorías con fail-open (§2.6) → matriz de asignación (§2.3) →
persistencia por distrito. Una conexión directa a las bases principales sería otra implementación
de `FuenteIntake`: el orquestador y la UI no cambian.

---

## 3. Arquitectura Frontend (React 19 + Tailwind v4)

### 3.1 Árbol de componentes — `src/App.tsx`

`App` es el orquestador único con **cinco pestañas** (`VistaPrincipal`). Todas leen y escriben
sobre el **distrito activo**:

1. **Centro de Mando** (`'centro_mando'`, **pantalla inicial por defecto**) → `AnaliticaDashboard`.
2. **Control de Instalaciones** (`'instalaciones'`) → `ControlInstalaciones`.
3. **Cierres Técnicos** (`'cierres_tecnicos'`) → `CierresTecnicos` (ventana de 7 días).
4. **Gestión Territorial** (`'territorio'`) → `GestionTerritorial`: directorio (`DirectorioTecnicos`),
   detalle de un técnico (`DetalleTecnicoTerritorio`) y categorías de servicios.
5. **Auditoría de Cierres** (`'cierres'`) → `AuditoriaCierresDashboard`.

El PDF consolidado se titula **"Consolidado {distrito}"** (`PdfExportModal`, `pdfGenerator.ts`).

El antiguo **"Despacho en Vivo"** (`ServiceTable` + `MetricCards`) fue **retirado definitivamente**:
el Centro de Mando lo reemplaza como única vista operativa.

**Estados globales** (levantados en `App`):

| Estado              | Tipo                          | Origen |
|---------------------|-------------------------------|--------|
| `serviciosActivos`  | `Servicio[]`                  | `getServiciosActivos()` |
| `tecnicos`          | `Tecnico[]`                   | `getTecnicos()` |
| `reglas`            | `ReglaConTecnico[]`           | `getReglas()` |
| `ciudadesActivas`   | `Record<string, string[]>`    | `getCiudadesActivas()` |
| `resultadoCierres`  | `ResultadoCierres \| null`    | levantado para persistir entre pestañas |
| `tecnicoSeleccionadoId` | `string \| null`          | navegación del directorio territorial |

Flujos principales:

- **Ingesta** (`handleProcesar`): `ejecutarIntake` (capa de intake, §2.7; `xlsx` se carga de forma
  diferida) → `aplicarMatrizAsignacion` → persistencia del distrito → recarga de datos.
- **Sincronización** (`handleSincronizar`): `reasignarServiciosActivos()` re-aplica la matriz.
- **Auditoría de cierres**: `calcularCierres()` compara dos cortes; se persiste en
  `auditorias_cierres` y se hidrata con `getUltimaAuditoriaCierres()`.

Modal global: `PdfExportModal` ("Exportar PDF"). Toasts en `ToastContainer` vía `notificar`.

### 3.2 Centro de Mando — `src/components/analitica/AnaliticaDashboard.tsx`

Orquestador del módulo de analítica (sin consultar BD; trabaja sobre `serviciosActivos`):

- **Multi-select de sucursales** (`MultiSelectFilter`) con conteos canónicos.
- **"Cargar Reporte Sigma"**: modal con `FileUpload` que dispara `handleProcesar`.
- Layout **4/12 + 8/12**: `BalanceCuadrillas` (izquierda) + `RadiografiaTecnico` / `RadarMasivos`
  (derecha). Debajo, `RadarFlotantes` + `ControlCalidad` (2 columnas).

#### Selección Múltiple de Cuadrillas (despacho táctico conjunto)

Estado `tecnicosSeleccionadosIds: string[]` (puede incluir `'sin_asignar'` como pseudo-técnico):

- `toggleTecnico(id)` añade/remueve; `seleccionarTodosDeCiudad(ciudad)` /
  `deseleccionarTodosDeCiudad(ciudad)` actúan en masa; `limpiarSeleccionTecnicos()` vuelve a la
  vista global.
- `serviciosSeleccionados` = unión de las órdenes de todos los seleccionados (respeta el alcance
  de ciudad de "Sin Asignar").

`BalanceCuadrillas` (doble vista "Por Sucursal" / "Ranking Técnicos"): checkboxes accesibles por
fila, acción `☑️ Seleccionar todos en {ciudad}` / `Desmarcar`, barra flotante de selección activa
(`N técnicos seleccionados · ✕ Limpiar`), "Sin Asignar" fijado arriba y ordenamiento asc/desc.

`RadiografiaTecnico` (modo multicuadrilla): recibe `tecnicos: Tecnico[]`. Cabecera dinámica
(1 técnico → nombre; ≥2 → `👥 N Técnicos Seleccionados (ciudades)` + `Despacho táctico conjunto`).
Chips de servicio agregados (suman frecuencias de todos). Columna `TÉCNICO` visible en la tabla
cuando hay >1. Exporta planilla conjunta por grupos.

### 3.3 Radiografía y umbral dinámico — `RadiografiaTecnico.tsx`

- **Selector de umbral de días** (`UMBRALES_RAPIDOS`): `Todas` / `≥ 2 (Con retraso)` /
  `≥ 3 (Críticas)` / `≥ 5 (Muy críticas)` / `≥ 7 (Severas)`. Filtra la vista y el nombre del PDF
  (`PD-…-mas-Ndias-….pdf`).
- **Vista por barrios o lista**; ordenamiento por columna (días/orden/ciudad/barrio/cliente/servicio).
- **Clasificación liviano/pesado** vía `esServicioLiviano` (`tiposServicio.ts`).

### 3.4 Exportación dual (PDF + captura HD)

- **PDF 1-clic** — `generarPlanillaPdf(grupos, opciones)` (`pdfGenerator.ts`, único generador): planilla
  física por técnico (grupos de la selección, órdenes ya filtradas por chips + umbral). **6 columnas**:
  Días · Orden # · Ciudad · Barrio/Dirección · Cliente/Teléfono/Ref. Pago · Tipo de Servicio (sin la
  antigua columna `Firma Cliente`). Carga **diferida** de `jspdf` + `jspdf-autotable` (chunks
  separados). El pie de página conserva las firmas de Supervisor y Técnico.
- **Orden de filas** — el modal consolidado (`PdfExportModal.tsx`) no envía `respetarOrden`, por lo
  que aplica la **REGLA DE ORO** (SLA descendente por `dias_antiguedad`). La Radiografía
  (`RadiografiaTecnico.tsx`) envía `respetarOrden: true` y conserva el orden de pantalla.
- **Captura HD para WhatsApp** — `html-to-image` (`imageExporter.ts`): `capturarElementoComoImagen`
  a escala 2x (fondo navy), `copiarImagenAlPortapapeles` (ClipboardItem PNG) con fallback a
  `descargarBlob`. Reemplaza a `html2canvas` (incompatible con OKLCH de Tailwind v4).

### 3.5 Módulo Territorial — `src/components/territorio/`

- `DirectorioTecnicos.tsx`: directorio maestro con búsqueda, pestañas de filtro e importación de
  matriz Excel (`importarMatrizDesdeExcel`).
- `DetalleTecnicoTerritorio.tsx`: configurador de barrios por ciudad (cobertura total, tablero de
  barrios con traspaso de titular) y botón **Eliminar Técnico** (`eliminarTecnico`: reglas →
  ciudades → desvínculo de operadores → técnico). El selector de servicios específicos fue retirado.
- Chips de barrios: se derivan de los datos vivos (reglas `reglas_asignacion` + `servicios`) y se
  complementan con la semilla estática de `src/lib/catalogoBarrios.ts` (`barriosSemilla`), de modo
  que una ciudad recién habilitada ya muestra barrios seleccionables en cold start. La semilla se
  normaliza con `limpiarBarrio` y nunca pisa un barrio vivo ya existente.

### 3.6 Auditoría de Cierres — `src/components/cierres/`

`AuditoriaCierresDashboard` compara dos cortes (`calcularCierres`), muestra `RankingCierres`,
`RadiografiaCierres`, `BalanceNetoSucursales` y `AlertasRendimiento`, y persiste el resultado en
`auditorias_cierres` (`guardarAuditoriaCierres` / `getUltimaAuditoriaCierres`).

---

## 4. Invariantes del Sistema (no negociables)

1. **`limpiarTexto` es la única fuente de verdad de normalización.**
   Todo cruce geográfico usa `limpiarTexto`; el barrio usa `limpiarBarrio` (fusiona nodos sin tocar
   el prefijo de ciudad). Prohibido comparar cadenas crudas en claves de asignación.

2. **La jurisdicción del distrito activo se aplica SIEMPRE** (Fase 4).
   Se lee de `src/config/distritos.ts` (`esCiudadDeDistrito`, `canonicaEnDistrito`,
   `canonicaGlobal`, `claveCiudadEnDistrito`, `claveBarrioEnDistrito`); nada se fija en Cali.
   Ninguna zona ajena entra al despacho, a las métricas ni a los PDF.

3. **Células Territoriales.**
   El modelo de cuadrillas flotantes por servicio específico queda **formalmente retirado de la
   interfaz** (30 nov 2026).
   - 🛵 **Operador de Zona (Moto):** titular absoluto del 100% de los servicios del barrio asignado
     (regla `prioridad = 2`, `tipo_servicio = NULL`). Un barrio tiene un único titular por
     `(ciudad, barrio)`.
   - 🚛 **Patrulla de Zona (Carro):** célula de supervisión, escalera y apoyo pesado multiciudad. No
     tiene reglas propias; su carga es la unión de los barrios de sus operadores (`patrulla_id`).

   El cruce sigue evaluando **P1 → P2 → null** solo por retrocompatibilidad con reglas legacy
   (`tipo_servicio != null`), que se convierten en cobertura total al guardar la cuadrilla del
   técnico. La UI ya no crea reglas P1. Nunca reintroducir fallback por ciudad (P3).

4. **Línea base por distrito, atómica.** Cada distrito tiene como máximo una línea base (índice
   único parcial `idx_unico_lote_linea_base_distrito`). La promoción la hace la función SQL
   `activar_linea_base(p_distrito, p_lote)` (`migration_linea_base_atomica.sql`), en una sola
   transacción. Solo se promueve un lote cuyo número de servicios coincide con `total_servicios`.

5. **El motor de asignación no resuelve alias.** `aplicarMatrizAsignacion` compara claves ya
   canónicas tal cual llegan y no conoce sucursales ni alias. Las ciudades se canonizan antes de
   escribir (`canonicaGlobal`) y al leer por distrito (`canonicaEnDistrito`). Un alias sin
   canonizar no encuentra su regla.

---

### Mapa de archivos clave

```
src/
  App.tsx                              Orquestador: 3 pestañas, estados globales, flujos
  config/
    distritos.ts                       registro de distritos: jurisdicción y claves canónicas (invariante #2)
    faseIntake.ts                      distritos con carga de datos habilitada
  context/
    DistritoProvider.tsx               distrito activo + localStorage (millaops.distritoActivo)
    distritoContext.ts                 contexto y clave de almacenamiento
  lib/
    normalizer.ts                      limpiarTexto / limpiarPrefijoNodo / limpiarBarrio (invariante #1)
    catalogoBarrios.ts                 semilla de barrios por ciudad (cold start territorial)
    sla.ts                             semáforo SLA (≤1 verde · 2 amarillo · ≥3 rojo)
    tiposServicio.ts                   catálogo oficial de 73 tipos + clasificación liviano/pesado
    supabase.ts                        cliente Supabase + isSupabaseConfigured
    imageExporter.ts                   captura HD html-to-image + copiado/descarga PNG
    dateParser.ts                      fecha embebida del nombre Sigma + formato de rango
    utils.ts                           cn()
  services/
    excelParser.ts                     ingesta Sigma + matriz Excel (xlsx diferido)
    assignmentEngine.ts                cascada P1 (flotante) → P2 (general) + calcularPrioridad
    supabaseService.ts                 operaciones BD + asignarCuadrilla + leerTodasLasFilas + auditorías
    pdfGenerator.ts                    generarPlanillaPdf (jspdf diferido)
    reconciliationService.ts           calcularCierres (ResultadoCierres · BalanceCiudad.neto)
    intake/
      fuente.ts                        contrato FuenteIntake y tipos de entrada
      fuenteArchivoSigma.ts            fuente actual: archivo Sigma (.xlsx/.csv)
      ejecutarIntake.ts                orquestador: ejecutarIntake y previsualizarIntake
  components/
    MultiSelectFilter.tsx              combobox multi-selección con buscador
    PdfExportModal.tsx                 modal consolidado con filtro de ciudad
    analitica/
      AnaliticaDashboard.tsx           Centro de Mando (multi-select + drill-down)
      BalanceCuadrillas.tsx            doble vista + selección múltiple + "Sin Asignar"
      RadiografiaTecnico.tsx           radiografía mono/multicuadrilla + umbral + export
      RadarMasivos.tsx                 radar global (sin selección)
      RadarFlotantes.tsx               filtro de flota liviana/pesada
      ControlCalidad.tsx               órdenes críticas / balance de ciudades
      TarjetaAnalitica.tsx             primitivas de tarjeta + BarraProgreso
    territorio/
      DirectorioTecnicos.tsx           directorio + importador de matriz
      DetalleTecnicoTerritorio.tsx     configurador de cuadrillas
    cierres/
      AuditoriaCierresDashboard.tsx    comparación de cortes + persistencia
      RankingCierres.tsx / RadiografiaCierres.tsx / BalanceNetoSucursales.tsx / AlertasRendimiento.tsx
supabase/
  schema.sql                           esquema base + RLS + seed demo
  seed_matriz_completa.sql             30 técnicos + reglas (idempotente)
  migration_flotantes.sql              ⚠️ pendiente: idx_regla_especialidad_unica (P1/P2)
  migration_tecnicos_ciudades.sql      ✅ aplicada: tabla tecnicos_ciudades
  migration_auditorias_cierres.sql     ✅ aplicada: tabla auditorias_cierres
  migration_toro_foronda.sql           ✅ aplicada: cobertura Foronda (Toro Valle + La Union Valle)
  migration_distrito.sql               ✅ aplicada: columna distrito + línea base por distrito
  migration_linea_base_atomica.sql     ✅ aplicada: RPC activar_linea_base
  migration_fase4_canonizar.sql        ✅ aplicada: canonización de ciudades (Fase 4, paso 13)
  migration_catalogo_barrios.sql       sin registro: tabla catalogo_barrios
  migration_recuperar_barrios_huerfanos.sql  sin registro: rellena catalogo_barrios (requiere el anterior)
  migration_novedades_instalaciones.sql      sin registro: tabla novedades_instalaciones
  migration_servicios_instalaciones.sql      sin registro: tabla servicios_instalaciones (silo)
  migration_servicios_cierres.sql            sin registro: tabla servicios_cierres (ventana de 7 días)
  seed_categorias.sql                  plantilla: categorias_servicios y mapeo_servicios (datos desde la base viva)
```
