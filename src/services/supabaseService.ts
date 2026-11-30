import { supabase } from '../lib/supabase'
import { aplicarMatrizAsignacion, calcularPrioridad } from './assignmentEngine'
import { limpiarBarrio, limpiarPrefijoNodo, limpiarTexto } from '../lib/normalizer'
import {
  canonicaEnDistrito,
  canonicaGlobal,
  distritoDeCiudad,
  esCiudadDeDistrito,
  esDistritoId,
  getDistrito,
} from '../config/distritos'
import type { DistritoId } from '../config/distritos'
import type { Database } from '../types/database'
import type {
  CategoriaConServicios,
  CategoriaServicio,
  CierreTecnico,
  ConfigCuadrilla,
  EntradaNovedadInstalacion,
  EstadoGestionNovedad,
  FilaMatrizImport,
  MapeoServicio,
  NovedadInstalacion,
  NuevaRegla,
  ReglaAsignacion,
  ReglaConTecnico,
  RolTecnico,
  Servicio,
  ServicioNuevo,
  Tecnico,
  TipoNovedadInstalacion,
} from '../types'

type TecnicoRow = Database['public']['Tables']['tecnicos']['Row']
type ReglaRow = Database['public']['Tables']['reglas_asignacion']['Row']
type ServicioRow = Database['public']['Tables']['servicios']['Row']
type AuditoriaCierresRow = Database['public']['Tables']['auditorias_cierres']['Row']
type AuditoriaCierresInsert = Database['public']['Tables']['auditorias_cierres']['Insert']
type CategoriaRow = Database['public']['Tables']['categorias_servicios']['Row']
type CategoriaInsert = Database['public']['Tables']['categorias_servicios']['Insert']
type MapeoServicioRow = Database['public']['Tables']['mapeo_servicios']['Row']
type NovedadInstalacionRow = Database['public']['Tables']['novedades_instalaciones']['Row']
type NovedadInstalacionInsert =
  Database['public']['Tables']['novedades_instalaciones']['Insert']
type InstalacionRow = Database['public']['Tables']['servicios_instalaciones']['Row']
type InstalacionInsert = Database['public']['Tables']['servicios_instalaciones']['Insert']
type CierreRow = Database['public']['Tables']['servicios_cierres']['Row']
type CierreInsert = Database['public']['Tables']['servicios_cierres']['Insert']

// Supabase limita el payload de una inserción; se particiona en lotes de 500.
const TAMANO_LOTE_INSERCION = 500
// Lote de actualización masiva para la reasignación de servicios.
const TAMANO_LOTE_ACTUALIZACION = 200
// PostgREST trunca las LECTURAS a 1.000 filas por defecto; se pagina por lotes.
const TAMANO_PAGINA_LECTURA = 1000
// Borrado por ids: 100 UUID por petición mantiene la URL corta y cada DELETE
// muy por debajo del `statement_timeout` de 3 s del rol anon.
const TAMANO_LOTE_BORRADO = 100
// Un lote provisional (no línea base) más antiguo que esto es un resto de una
// carga caída a mitad: se limpia al inicio de la siguiente carga del distrito.
// El margen evita borrar el lote provisional de otra carga en curso.
const MINUTOS_LOTE_HUERFANO = 30
// Mismo valor que el DEFAULT de `tecnicos.distrito` en la base.
const DISTRITO_TECNICO_POR_DEFECTO: DistritoId = 'cali_sur'

/**
 * Protección de capa de servicio: rechaza ANTES de tocar la base cualquier
 * conjunto que contenga filas de otro distrito. Así ningún llamador (la UI de
 * hoy o una conexión directa futura) puede escribir datos en el distrito
 * equivocado ni borrar lo de un distrito con datos de otro.
 */
function validarPertenenciaDistrito(
  items: ReadonlyArray<{ ciudad: string }>,
  distrito: DistritoId,
  etiqueta: string,
): void {
  const ajenas = new Set<string>()
  for (const item of items) {
    if (!esCiudadDeDistrito(item.ciudad, distrito)) ajenas.add(item.ciudad || '(sin ciudad)')
  }
  if (ajenas.size > 0) {
    const muestra = [...ajenas].slice(0, 5).join(', ')
    throw new Error(
      `Carga de ${etiqueta} rechazada: hay filas que no pertenecen a ${getDistrito(distrito).nombre} ` +
        `(${muestra}${ajenas.size > 5 ? '…' : ''}). No se modificó nada.`,
    )
  }
}

/**
 * Lee TODAS las filas de una consulta paginando con `.range()`.
 *
 * Supabase/PostgREST devuelve como máximo 1.000 filas por petición, por lo que
 * una lectura `select('*')` sin paginar ocultaba silenciosamente el resto de la
 * matriz (p. ej. las cuadrillas flotantes de un técnico), mostrando datos
 * incompletos tras recargar. Esta helper recorre todas las páginas y las une.
 */
async function leerTodasLasFilas<T>(
  consulta: (desde: number, hasta: number) => PromiseLike<{
    data: T[] | null
    error: { message: string } | null
  }>,
): Promise<
  { data: T[]; error: null } | { data: null; error: { message: string } }
> {
  const filas: T[] = []
  for (let desde = 0; ; desde += TAMANO_PAGINA_LECTURA) {
    const { data, error } = await consulta(desde, desde + TAMANO_PAGINA_LECTURA - 1)
    if (error) return { data: null, error }
    if (!data || data.length === 0) break
    filas.push(...data)
    if (data.length < TAMANO_PAGINA_LECTURA) break
  }
  return { data: filas, error: null }
}

/** Normaliza el rol de célula; ignora valores fuera del dominio permitido. */
function normalizarRol(valor: string | null): RolTecnico | null {
  return valor === 'operador' || valor === 'patrulla' ? valor : null
}

function mapTecnico(row: TecnicoRow): Tecnico {
  return {
    id: row.id,
    nombre: row.nombre,
    // Un valor fuera del registro (dato legado o escrito a mano) cae en el
    // distrito por defecto, igual que el DEFAULT de la columna.
    distrito: esDistritoId(row.distrito) ? row.distrito : DISTRITO_TECNICO_POR_DEFECTO,
    documento: row.documento ?? undefined,
    telefono: row.telefono ?? undefined,
    placa: row.placa ?? undefined,
    rol: normalizarRol(row.rol),
    patrulla_id: row.patrulla_id ?? null,
    activo: row.activo,
  }
}

function mapServicio(row: ServicioRow): Servicio {
  return {
    id: row.id,
    lote_id: row.lote_id,
    numero_orden: row.numero_orden,
    ciudad: row.ciudad,
    barrio: row.barrio,
    direccion: row.direccion ?? undefined,
    tipo_servicio: row.tipo_servicio,
    nombre_cliente: row.nombre_cliente ?? undefined,
    telefono_cliente: row.telefono_cliente ?? undefined,
    referencia_pago: row.referencia_pago ?? undefined,
    identificacion: row.identificacion ?? undefined,
    estado_sigma: row.estado_sigma ?? undefined,
    fecha_creacion: row.fecha_creacion,
    dias_antiguedad: row.dias_antiguedad,
    tecnico_id: row.tecnico_id,
    estado: row.estado,
  }
}

function mapReglaConTecnico(regla: ReglaRow, tecnico: TecnicoRow): ReglaConTecnico {
  return { ...mapRegla(regla), tecnico: mapTecnico(tecnico) }
}

function mapRegla(row: ReglaRow): ReglaAsignacion {
  return {
    id: row.id,
    tecnico_id: row.tecnico_id,
    ciudad: row.ciudad,
    barrio: row.barrio ?? undefined,
    tipo_servicio: row.tipo_servicio ?? undefined,
    prioridad: row.prioridad,
  }
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

/** Devuelve los técnicos de un distrito ordenados por nombre. */
export async function getTecnicos(distrito: DistritoId): Promise<Tecnico[]> {
  const { data, error } = await supabase
    .from('tecnicos')
    .select('*')
    .eq('distrito', distrito)
    .order('nombre', { ascending: true })

  if (error) throw new Error(`Error al obtener técnicos: ${error.message}`)
  return (data ?? []).map(mapTecnico)
}

/** Ids de los técnicos de un distrito (paginado). */
async function idsTecnicosDelDistrito(distrito: DistritoId): Promise<Set<string>> {
  const { data, error } = await leerTodasLasFilas<{ id: string }>((desde, hasta) =>
    supabase.from('tecnicos').select('id').eq('distrito', distrito).order('id').range(desde, hasta),
  )
  if (error) throw new Error(`Error al obtener técnicos del distrito: ${error.message}`)
  return new Set(data.map((t) => t.id))
}

/** Datos para crear un nuevo técnico. */
export interface NuevoTecnicoInput {
  nombre: string
  telefono?: string
  documento?: string
  placa?: string
  rol?: RolTecnico | null
  patrulla_id?: string | null
}

/** Distrito de un técnico leído de la base (valor desconocido → por defecto). */
async function leerDistritoDeTecnico(tecnicoId: string): Promise<DistritoId> {
  const { data, error } = await supabase
    .from('tecnicos')
    .select('id, distrito')
    .eq('id', tecnicoId)
    .maybeSingle()
  if (error) throw new Error(`Error al leer el distrito del técnico: ${error.message}`)
  if (!data) throw new Error('El técnico no existe o fue eliminado. No se modificó nada.')
  return esDistritoId(data.distrito) ? data.distrito : DISTRITO_TECNICO_POR_DEFECTO
}

/**
 * Protección de capa de servicio: una patrulla solo puede supervisar
 * operadores de su mismo distrito. Lee la patrulla ANTES de escribir.
 */
async function validarPatrullaDelDistrito(patrullaId: string, distrito: DistritoId): Promise<void> {
  const distritoPatrulla = await leerDistritoDeTecnico(patrullaId)
  if (distritoPatrulla !== distrito) {
    throw new Error(
      `La patrulla pertenece a ${getDistrito(distritoPatrulla).nombre} y el técnico a ` +
        `${getDistrito(distrito).nombre}: una patrulla solo supervisa operadores de su ` +
        'distrito. No se modificó nada.',
    )
  }
}

/**
 * Resuelve la ciudad a su nombre canónico y verifica que pertenezca al
 * distrito. Lanza (sin escribir nada) si la ciudad no está registrada o es de
 * otro distrito: "Toro" → "Toro Valle"; "Pereira" con distrito cali_sur → error.
 */
function ciudadCanonicaDelDistrito(ciudad: string, distrito: DistritoId): string {
  const canonica = canonicaGlobal(ciudad)
  const texto = ciudad.trim() || '(vacía)'
  if (!canonica) {
    throw new Error(`La ciudad "${texto}" no está registrada en ningún distrito. No se modificó nada.`)
  }
  const propio = distritoDeCiudad(canonica)
  if (!propio || propio.id !== distrito) {
    throw new Error(
      `La ciudad "${canonica}" pertenece a ${propio?.nombre ?? 'otro distrito'}, no a ` +
        `${getDistrito(distrito).nombre}. No se modificó nada.`,
    )
  }
  return canonica
}

/**
 * Crea un técnico nuevo (activo) en el distrito indicado y devuelve el
 * registro persistido. El distrito se escribe explícitamente (no se confía en
 * el DEFAULT de la columna).
 */
export async function crearTecnico(
  distrito: DistritoId,
  input: NuevoTecnicoInput,
): Promise<Tecnico> {
  if (input.patrulla_id) await validarPatrullaDelDistrito(input.patrulla_id, distrito)

  const fila: Database['public']['Tables']['tecnicos']['Insert'] = {
    nombre: input.nombre.trim(),
    activo: true,
    distrito,
  }
  const telefono = input.telefono?.trim()
  const documento = input.documento?.trim()
  const placa = input.placa?.trim()
  if (telefono) fila.telefono = telefono
  if (documento) fila.documento = documento
  if (placa) fila.placa = placa
  if (input.rol) fila.rol = input.rol
  if (input.patrulla_id !== null && input.patrulla_id !== undefined) {
    fila.patrulla_id = input.patrulla_id
  }

  const { data, error } = await supabase.from('tecnicos').insert(fila).select('*').single()

  if (error) throw new Error(`Error al crear el técnico: ${error.message}`)
  if (!data) throw new Error('No se recibió confirmación al crear el técnico.')
  return mapTecnico(data)
}

/** Actualiza la ficha técnica de un técnico (solo los campos enviados). */
export async function actualizarTecnico(
  tecnicoId: string,
  cambios: Partial<Omit<NuevoTecnicoInput, 'nombre'>> & { nombre?: string },
): Promise<Tecnico> {
  const fila: Database['public']['Tables']['tecnicos']['Update'] = {}

  // Un string vacío se persiste como NULL (limpieza explícita del campo).
  const normalizarTexto = (valor: string): string | null => {
    const limpio = valor.trim()
    return limpio === '' ? null : limpio
  }

  if (cambios.nombre !== undefined) {
    const nombre = cambios.nombre.trim()
    if (nombre === '') throw new Error('El nombre del técnico no puede estar vacío.')
    fila.nombre = nombre
  }
  if (cambios.telefono !== undefined) {
    fila.telefono = normalizarTexto(cambios.telefono)
  }
  if (cambios.documento !== undefined) {
    fila.documento = normalizarTexto(cambios.documento)
  }
  if (cambios.placa !== undefined) {
    fila.placa = normalizarTexto(cambios.placa)
  }
  if (cambios.rol !== undefined) {
    fila.rol = normalizarRol(cambios.rol)
  }
  if (cambios.patrulla_id !== undefined) {
    fila.patrulla_id = cambios.patrulla_id
  }

  if (Object.keys(fila).length === 0) {
    throw new Error('No se recibieron campos para actualizar el técnico.')
  }

  // Patrulla de otro distrito: se rechaza antes de escribir.
  if (cambios.patrulla_id) {
    const distritoTecnico = await leerDistritoDeTecnico(tecnicoId)
    await validarPatrullaDelDistrito(cambios.patrulla_id, distritoTecnico)
  }

  const { data, error } = await supabase
    .from('tecnicos')
    .update(fila)
    .eq('id', tecnicoId)
    .select('*')
    .single()

  if (error) throw new Error(`Error al actualizar el técnico: ${error.message}`)
  if (!data) throw new Error('No se recibió confirmación al actualizar el técnico.')
  return mapTecnico(data)
}

/**
 * Desvincula en cascada los operadores que dependen de una patrulla
 * (`UPDATE tecnicos SET patrulla_id = NULL WHERE patrulla_id = $id`).
 *
 * Replica el comportamiento `ON DELETE SET NULL` de la FK: si una patrulla se
 * degrada a operador, sus operadores quedan huérfanos e independientes en vez
 * de apuntar a una ficha que ya no supervisa. Devuelve cuántos se liberaron.
 */
export async function desvincularOperadoresDePatrulla(patrullaId: string): Promise<number> {
  const { data, error } = await supabase
    .from('tecnicos')
    .update({ patrulla_id: null })
    .eq('patrulla_id', patrullaId)
    .select('id')

  if (error) {
    throw new Error(`No se pudieron desvincular los operadores de la patrulla: ${error.message}`)
  }
  return data?.length ?? 0
}

/**
 * Elimina un técnico en cascada explícita (no depende de que las FK del entorno
 * tengan ON DELETE configurado):
 *   1. Libera todos sus barrios (`reglas_asignacion`).
 *   2. Borra sus ciudades activas (`tecnicos_ciudades`).
 *   3. Desvincula a los operadores que dependían de él si era patrulla.
 *   4. Borra el registro de `tecnicos`.
 * Las órdenes de `servicios` que tenía asignadas quedan en `tecnico_id = NULL`
 * por la FK `ON DELETE SET NULL` (pasan a "Sin asignar").
 */
export async function eliminarTecnico(id: string): Promise<boolean> {
  const { error: reglasError } = await supabase
    .from('reglas_asignacion')
    .delete()
    .eq('tecnico_id', id)
  if (reglasError) {
    throw new Error(`No se pudieron liberar los barrios del técnico: ${reglasError.message}`)
  }

  const { error: ciudadesError } = await supabase
    .from('tecnicos_ciudades')
    .delete()
    .eq('tecnico_id', id)
  if (ciudadesError) {
    throw new Error(`No se pudieron borrar las ciudades del técnico: ${ciudadesError.message}`)
  }

  await desvincularOperadoresDePatrulla(id)

  const { data, error: tecnicoError } = await supabase
    .from('tecnicos')
    .delete()
    .eq('id', id)
    .select('id')
  if (tecnicoError) {
    throw new Error(`No se pudo eliminar el técnico: ${tecnicoError.message}`)
  }
  if (!data || data.length === 0) {
    throw new Error('El técnico no existe o ya fue eliminado.')
  }
  return true
}

/**
 * Devuelve las reglas de asignación de los técnicos del distrito, con su
 * técnico relacionado. Se filtra por el distrito del TÉCNICO (no por la ciudad
 * de la regla) para no ocultar reglas legadas; el motor de asignación no cambia.
 */
export async function getReglas(distrito: DistritoId): Promise<ReglaConTecnico[]> {
  const [reglasResult, tecnicosResult] = await Promise.all([
    leerTodasLasFilas<ReglaRow>((desde, hasta) =>
      supabase.from('reglas_asignacion').select('*').order('id').range(desde, hasta),
    ),
    leerTodasLasFilas<TecnicoRow>((desde, hasta) =>
      supabase
        .from('tecnicos')
        .select('*')
        .eq('distrito', distrito)
        .order('id')
        .range(desde, hasta),
    ),
  ])

  if (reglasResult.error) {
    throw new Error(`Error al obtener reglas: ${reglasResult.error.message}`)
  }
  if (tecnicosResult.error) {
    throw new Error(`Error al obtener técnicos: ${tecnicosResult.error.message}`)
  }

  // Solo técnicos del distrito: las reglas de técnicos de otros distritos se descartan.
  const tecnicosPorId = new Map(tecnicosResult.data.map((t) => [t.id, t]))

  return reglasResult.data.flatMap((regla) => {
    const tecnico = tecnicosPorId.get(regla.tecnico_id)
    if (!tecnico) return []
    return [mapReglaConTecnico(regla, tecnico)]
  })
}

/**
 * Devuelve los servicios activos del despacho de un distrito (su línea base).
 * El índice único `idx_unico_lote_linea_base_distrito` garantiza como máximo
 * una línea base por distrito, así que `.maybeSingle()` es seguro.
 */
export async function getServiciosActivos(distrito: DistritoId): Promise<Servicio[]> {
  const { data: lote, error: loteError } = await supabase
    .from('lotes_carga')
    .select('id')
    .eq('es_linea_base', true)
    .eq('distrito', distrito)
    .maybeSingle()

  if (loteError) throw new Error(`Error al obtener el despacho activo: ${loteError.message}`)
  if (!lote) return []

  const { data: servicios, error: serviciosError } = await leerTodasLasFilas<ServicioRow>(
    (desde, hasta) =>
      supabase
        .from('servicios')
        .select('*')
        .eq('lote_id', lote.id)
        .order('id')
        .range(desde, hasta),
  )

  if (serviciosError) {
    throw new Error(`Error al obtener los servicios: ${serviciosError.message}`)
  }

  // Lista blanca de jurisdicción del distrito: excluye órdenes de zonas ajenas.
  return servicios.map(mapServicio).filter((s) => esCiudadDeDistrito(s.ciudad, distrito))
}

/**
 * Nutre el catálogo maestro `catalogo_barrios` con los barrios observados.
 *
 * Los chips de Gestión Territorial se construían solo desde `servicios` +
 * `reglas_asignacion` (+ semilla estática); un barrio sin órdenes y sin dueño
 * desaparecía de la pantalla y quedaba inaccesible. El catálogo es acumulativo
 * y NUNCA se borra: una vez visto, el barrio siempre se puede reasignar.
 *
 * La ciudad se persiste en su forma canónica (`canonicaGlobal`). Si ALGÚN par
 * trae una ciudad no registrada o de otro distrito, no se escribe nada.
 *
 * Tolerante a fallos: corre después de cambios ya confirmados (línea base,
 * cuadrilla), así que nunca lanza: si rechaza el conjunto o la tabla no existe
 * (migración pendiente) devuelve 0 y registra el aviso. Todo se normaliza con
 * `limpiarTexto` y `limpiarBarrio` (Invariante #1).
 */
export async function sincronizarCatalogoBarrios(
  distrito: DistritoId,
  pares: Array<{ ciudad: string; barrio: string | null }>,
): Promise<number> {
  // Clave (ciudad canónica, barrio canónico) → texto legible a persistir.
  const unicos = new Map<string, { ciudad: string; barrio: string }>()

  for (const { ciudad, barrio } of pares) {
    const nombreBarrio = barrio?.trim() ?? ''
    if (!nombreBarrio) continue
    let canonica: string
    try {
      canonica = ciudadCanonicaDelDistrito(ciudad, distrito)
    } catch (error) {
      console.warn(
        '[sincronizarCatalogoBarrios] Conjunto rechazado, no se escribió nada:',
        error instanceof Error ? error.message : String(error),
      )
      return 0
    }
    const ck = limpiarTexto(canonica)
    const bk = limpiarBarrio(nombreBarrio)
    if (!ck || !bk) continue
    const clave = `${ck}|${bk}`
    if (!unicos.has(clave)) {
      // Se persiste el nombre legible sin el prefijo de nodo comercial.
      unicos.set(clave, { ciudad: canonica, barrio: limpiarPrefijoNodo(nombreBarrio) })
    }
  }

  const filas = [...unicos.values()]
  if (filas.length === 0) return 0

  let insertadas = 0
  for (const chunk of chunkArray(filas, TAMANO_LOTE_INSERCION)) {
    const { error } = await supabase
      .from('catalogo_barrios')
      .upsert(chunk, { onConflict: 'ciudad,barrio', ignoreDuplicates: true })

    if (error) {
      // La tabla puede no existir todavía (migración pendiente): no se bloquea
      // la ingesta, el catálogo simplemente no crece hasta aplicarla.
      console.warn('[sincronizarCatalogoBarrios] No se pudo nutrir el catálogo:', error.message)
      return insertadas
    }
    insertadas += chunk.length
  }

  return insertadas
}

/**
 * Devuelve el catálogo maestro de barrios del distrito, agrupado por nombre
 * canónico de ciudad. La tabla no tiene columna `distrito`: se filtra por la
 * ciudad (las ciudades nunca se solapan entre distritos). Si la tabla aún no
 * existe (migración pendiente) devuelve un mapa vacío para no romper la UI.
 */
export async function getCatalogoBarrios(
  distrito: DistritoId,
): Promise<Map<string, Map<string, string>>> {
  const resultado = await leerTodasLasFilas<{ ciudad: string; barrio: string }>((desde, hasta) =>
    supabase.from('catalogo_barrios').select('ciudad, barrio').order('ciudad').range(desde, hasta),
  )

  const mapa = new Map<string, Map<string, string>>()
  if (resultado.error) {
    console.warn('[getCatalogoBarrios] Catálogo no disponible:', resultado.error.message)
    return mapa
  }

  for (const fila of resultado.data) {
    const canonica = canonicaEnDistrito(fila.ciudad, distrito)
    if (!canonica) continue // ciudad de otro distrito o no registrada
    const ck = limpiarTexto(canonica)
    const bk = limpiarBarrio(fila.barrio)
    if (!ck || !bk) continue
    const inner = mapa.get(ck) ?? new Map<string, string>()
    if (!inner.has(bk)) inner.set(bk, limpiarPrefijoNodo(fila.barrio))
    mapa.set(ck, inner)
  }

  return mapa
}

/** Resultado de reemplazar el despacho de un distrito. */
export interface ResultadoReemplazoDespacho {
  /** `true` si no se tocó nada (conjunto vacío): la línea base vigente sigue. */
  omitido: boolean
  insertados: number
  /** Lotes anteriores del distrito eliminados al activar la nueva línea base. */
  lotesReemplazados: number
}

/**
 * Borra un lote provisional que no llegó a activarse. Nunca toca una línea
 * base (filtro `es_linea_base = false`). Es de mejor esfuerzo: si falla (p. ej.
 * sin red), el lote queda huérfano y lo limpia la siguiente carga del distrito.
 */
async function descartarLoteProvisional(loteId: string): Promise<void> {
  const { error } = await supabase
    .from('lotes_carga')
    .delete()
    .eq('id', loteId)
    .eq('es_linea_base', false)
  if (error) {
    console.warn('[reemplazarServiciosActivos] No se pudo descartar el lote provisional:', error.message)
  }
}

/**
 * Reemplaza el despacho activo de UN distrito sin dejarlo nunca sin línea base.
 *
 * Carga por etapas: la línea base vigente del distrito no se toca hasta el
 * último paso, que es atómico en la base de datos.
 *   0. Protecciones: conjunto vacío → no se toca nada; filas de otro distrito
 *      → error antes de escribir.
 *   1. Limpia lotes provisionales huérfanos del distrito (> 30 min).
 *   2. Crea el lote provisional (`es_linea_base = false`, `total_servicios` =
 *      cantidad final) e inserta sus servicios por bloques de 500.
 *   3. `activar_linea_base` (RPC, una transacción): verifica que el lote está
 *      completo, lo promueve y borra los demás lotes DEL DISTRITO (la cascada
 *      solo alcanza sus servicios). Ver migration_linea_base_atomica.sql.
 *   4. Nutre el catálogo maestro de barrios.
 * Si algo falla antes del paso 3, se descarta el lote provisional y la línea
 * base anterior queda intacta.
 */
export async function reemplazarServiciosActivos(
  distrito: DistritoId,
  nombre: string,
  servicios: ServicioNuevo[],
): Promise<ResultadoReemplazoDespacho> {
  const nombreDistrito = getDistrito(distrito).nombre

  // 0. Protecciones de capa de servicio (antes de cualquier escritura).
  if (servicios.length === 0) return { omitido: true, insertados: 0, lotesReemplazados: 0 }
  validarPertenenciaDistrito(servicios, distrito, 'despacho')

  // 1. Restos de cargas caídas a mitad en este distrito (nunca una línea base).
  const limiteHuerfanos = new Date(Date.now() - MINUTOS_LOTE_HUERFANO * 60_000).toISOString()
  const { error: huerfanosError } = await supabase
    .from('lotes_carga')
    .delete()
    .eq('distrito', distrito)
    .eq('es_linea_base', false)
    .lt('created_at', limiteHuerfanos)
  if (huerfanosError) {
    throw new Error(
      `No se pudo preparar la carga de ${nombreDistrito}: ${huerfanosError.message}. No se modificó nada.`,
    )
  }

  // 2. Lote provisional: todavía NO es línea base, así que no compite con la
  //    vigente ni la reemplaza hasta que se active.
  const { data: lote, error: loteError } = await supabase
    .from('lotes_carga')
    .insert({
      nombre,
      fecha_corte: new Date().toISOString(),
      es_linea_base: false,
      total_servicios: servicios.length,
      distrito,
    })
    .select('id')
    .single()

  if (loteError) {
    throw new Error(
      `No se pudo crear el despacho de ${nombreDistrito}: ${loteError.message}. No se modificó nada.`,
    )
  }

  let lotesReemplazados = 0
  try {
    // Bloques de 500: cada INSERT cabe holgadamente en el statement_timeout de 3 s.
    for (const chunk of chunkArray(servicios, TAMANO_LOTE_INSERCION)) {
      // Se construyen explícitamente solo las columnas de la tabla: `tecnico_sigma`
      // y `fecha_cierre` son informativos del reporte y NO existen en `servicios`.
      const filas: Database['public']['Tables']['servicios']['Insert'][] = chunk.map(
        (servicio) => ({
          lote_id: lote.id,
          numero_orden: servicio.numero_orden,
          ciudad: servicio.ciudad,
          barrio: servicio.barrio,
          direccion: servicio.direccion ?? null,
          tipo_servicio: servicio.tipo_servicio,
          nombre_cliente: servicio.nombre_cliente ?? null,
          telefono_cliente: servicio.telefono_cliente ?? null,
          referencia_pago: servicio.referencia_pago ?? null,
          identificacion: servicio.identificacion ?? null,
          estado_sigma: servicio.estado_sigma ?? null,
          fecha_creacion: servicio.fecha_creacion,
          dias_antiguedad: servicio.dias_antiguedad,
          tecnico_id: servicio.tecnico_id,
          estado: servicio.estado,
        }),
      )
      const { error } = await supabase.from('servicios').insert(filas)
      if (error) throw new Error(error.message)
    }

    // 3. Activación atómica (una sola transacción en la base de datos).
    const { data: borrados, error: rpcError } = await supabase.rpc('activar_linea_base', {
      p_distrito: distrito,
      p_lote: lote.id,
    })
    if (rpcError) {
      throw new Error(
        rpcError.code === 'PGRST202'
          ? 'falta la función activar_linea_base en Supabase (ejecuta migration_linea_base_atomica.sql)'
          : rpcError.message,
      )
    }
    lotesReemplazados = borrados ?? 0
  } catch (error) {
    await descartarLoteProvisional(lote.id)
    const detalle = error instanceof Error ? error.message : String(error)
    throw new Error(
      `No se pudo cargar el despacho de ${nombreDistrito}: ${detalle}. ` +
        'La línea base vigente no se modificó.',
    )
  }

  // 4. Ya activada la línea base: nutrir el catálogo maestro con los barrios de
  //    este corte. Es acumulativo y tolerante a fallos (nunca lanza por la tabla).
  await sincronizarCatalogoBarrios(
    distrito,
    servicios.map((s) => ({ ciudad: s.ciudad, barrio: s.barrio })),
  )

  return { omitido: false, insertados: servicios.length, lotesReemplazados }
}

// ---- Importación masiva de la matriz de asignación ----

const TECNICOS_INVALIDOS = new Set(['', 'n/a', 'na', '-'])

function esTecnicoValido(nombre: string): boolean {
  const normalizado = nombre.trim().toLowerCase()
  if (TECNICOS_INVALIDOS.has(normalizado)) return false
  // Excluye placeholders como "Tecnico por asignar", "sin asignar", "pendiente".
  if (normalizado.includes('asignar') || normalizado.includes('pendiente')) return false
  return true
}

/** Técnicos del distrito indexados por nombre exacto (recortado) → id. */
async function tecnicosDelDistritoPorNombre(distrito: DistritoId): Promise<Map<string, string>> {
  const { data, error } = await leerTodasLasFilas<{ id: string; nombre: string }>((desde, hasta) =>
    supabase
      .from('tecnicos')
      .select('id, nombre')
      .eq('distrito', distrito)
      .order('id')
      .range(desde, hasta),
  )
  if (error) throw new Error(`Error al consultar técnicos: ${error.message}`)
  return new Map(data.map((t) => [t.nombre.trim(), t.id]))
}

/**
 * Garantiza que existan en el distrito técnicos con los nombres dados (inserta
 * los que falten, con ese distrito). La coincidencia por nombre es SOLO dentro
 * del distrito: un homónimo de otro distrito no se reutiliza, se crea una
 * ficha nueva. Devuelve cuántos se crearon y un mapa nombre → id.
 *
 * Los técnicos importados desde la matriz se insertan solo con `nombre`,
 * `activo` y `distrito`; `rol`, `placa` y `patrulla_id` quedan en NULL y se
 * clasifican después desde Gestión Territorial.
 */
async function asegurarTecnicos(
  distrito: DistritoId,
  nombres: string[],
): Promise<{ creados: number; porNombre: Map<string, string> }> {
  const porNombre = await tecnicosDelDistritoPorNombre(distrito)
  const faltantes = [...new Set(nombres.map((n) => n.trim()))].filter((n) => !porNombre.has(n))

  if (faltantes.length > 0) {
    const { data: insertados, error: insertError } = await supabase
      .from('tecnicos')
      .insert(faltantes.map((nombre) => ({ nombre, activo: true, distrito })))
      .select('id, nombre')

    if (insertError) throw new Error(`Error al insertar técnicos: ${insertError.message}`)

    for (const tecnico of insertados ?? []) {
      porNombre.set(tecnico.nombre.trim(), tecnico.id)
    }
  }

  return { creados: faltantes.length, porNombre }
}

/** Fila de la matriz rechazada en la validación previa (no se escribió nada). */
export interface FilaMatrizRechazada {
  /** Posición 1-based dentro de las filas recibidas. */
  fila: number
  ciudad: string
  barrio: string
  tecnico: string
  motivo: string
}

/** Resultado de importar la matriz: todo o nada. */
export type ResultadoImportacionMatriz =
  | {
      ok: true
      tecnicosCreados: number
      reglasCreadas: number
      /** Filas idénticas a una regla vigente del mismo técnico (no se reinsertan). */
      yaExistentes: number
      /** Filas repetidas dentro del propio archivo (mismo técnico y clave). */
      duplicadasEnArchivo: number
      /** Filas sin técnico real ("sin asignar", "pendiente", vacío): no generan regla. */
      sinTecnico: number
    }
  | { ok: false; rechazadas: FilaMatrizRechazada[] }

/**
 * Clave de titularidad de una regla: `${limpiarTexto(canónica)}|${limpiarBarrio(barrio)}`
 * para la cobertura general; las reglas por servicio (P1) añaden el tipo.
 */
function claveTitularidad(canonica: string, barrio: string | null | undefined, tipo: string | null | undefined): string {
  const base = `${limpiarTexto(canonica)}|${limpiarBarrio(barrio)}`
  return tipo ? `${base}|${limpiarTexto(tipo)}` : base
}

/**
 * Importa masivamente la matriz de asignación del distrito. TODO O NADA:
 *   1. Valida TODAS las filas antes de escribir: ciudad registrada y del
 *      distrito, sin choque con el titular vigente del barrio (clave canónica)
 *      ni con otra fila del archivo.
 *   2. Si hay alguna fila rechazada, no escribe NADA (ni técnicos ni reglas) y
 *      devuelve la lista.
 *   3. Si todo es válido: crea los técnicos que falten en el distrito e inserta
 *      las reglas nuevas con la ciudad canónica ("Toro" → "Toro Valle").
 * Nada se ignora en silencio: las filas ya existentes y las repetidas se cuentan.
 */
export async function importarMatrizDesdeExcel(
  distrito: DistritoId,
  filas: FilaMatrizImport[],
): Promise<ResultadoImportacionMatriz> {
  const [porNombre, reglasVigentes] = await Promise.all([
    tecnicosDelDistritoPorNombre(distrito),
    leerTodasLasFilas<ReglaRow>((desde, hasta) =>
      supabase.from('reglas_asignacion').select('*').order('id').range(desde, hasta),
    ),
  ])
  if (reglasVigentes.error) {
    throw new Error(`Error al leer las reglas vigentes: ${reglasVigentes.error.message}`)
  }

  // Titular vigente por clave canónica (solo reglas cuya ciudad es del distrito).
  const titularVigente = new Map<string, string>()
  for (const r of reglasVigentes.data) {
    const canonica = canonicaEnDistrito(r.ciudad, distrito)
    if (!canonica) continue
    const clave = claveTitularidad(canonica, r.barrio, r.tipo_servicio)
    if (!titularVigente.has(clave)) titularVigente.set(clave, r.tecnico_id)
  }

  const rechazadas: FilaMatrizRechazada[] = []
  const titularEnArchivo = new Map<string, { nombre: string; fila: number }>()
  const reglasPorNombre: Array<{ nombre: string; regla: Omit<NuevaRegla, 'tecnico_id'> }> = []
  let yaExistentes = 0
  let duplicadasEnArchivo = 0
  let sinTecnico = 0

  filas.forEach((fila, indice) => {
    const numero = indice + 1
    const nombre = (fila.tecnico ?? '').trim()
    const ciudadCruda = (fila.sucursal ?? '').trim()
    const barrio = (fila.barrio ?? '').trim()
    const tipo = (fila.tipo_servicio ?? '').trim()
    const rechazar = (motivo: string) =>
      rechazadas.push({ fila: numero, ciudad: ciudadCruda, barrio, tecnico: nombre, motivo })

    if (!esTecnicoValido(nombre)) {
      // Barrio sin técnico real: no es un error del archivo, pero se cuenta.
      sinTecnico++
      return
    }

    let canonica: string
    try {
      canonica = ciudadCanonicaDelDistrito(ciudadCruda, distrito)
    } catch (error) {
      rechazar(error instanceof Error ? error.message.replace(/ No se modificó nada\.$/, '') : String(error))
      return
    }

    const clave = claveTitularidad(canonica, barrio, tipo)

    // Choque dentro del propio archivo.
    const previa = titularEnArchivo.get(clave)
    if (previa) {
      if (previa.nombre === nombre) {
        duplicadasEnArchivo++
      } else {
        rechazar(`El barrio ya está asignado a otro técnico en la fila ${previa.fila} del archivo.`)
      }
      return
    }

    // Choque con el titular vigente en la base.
    const titular = titularVigente.get(clave)
    if (titular) {
      if (titular === porNombre.get(nombre)) {
        yaExistentes++
        titularEnArchivo.set(clave, { nombre, fila: numero })
        return
      }
      rechazar('El barrio ya tiene otro titular vigente. Libéralo o traspásalo desde Gestión Territorial.')
      return
    }

    titularEnArchivo.set(clave, { nombre, fila: numero })
    reglasPorNombre.push({
      nombre,
      regla: {
        ciudad: canonica,
        barrio: barrio || undefined,
        tipo_servicio: tipo || undefined,
        prioridad: calcularPrioridad(canonica, barrio || undefined, tipo || undefined),
      },
    })
  })

  // Todo o nada: con cualquier rechazo no se escribe nada.
  if (rechazadas.length > 0) return { ok: false, rechazadas }

  const nombresNecesarios = [...new Set(reglasPorNombre.map((r) => r.nombre))]
  const { creados: tecnicosCreados, porNombre: ids } = await asegurarTecnicos(
    distrito,
    nombresNecesarios,
  )

  const reglas: NuevaRegla[] = reglasPorNombre.map(({ nombre, regla }) => {
    const tecnicoId = ids.get(nombre)
    if (!tecnicoId) throw new Error(`No se obtuvo el id del técnico de la fila importada.`)
    return { ...regla, tecnico_id: tecnicoId }
  })

  let reglasCreadas = 0
  for (const chunk of chunkArray(reglas, TAMANO_LOTE_INSERCION)) {
    const { data, error } = await supabase.from('reglas_asignacion').insert(chunk).select('id')
    if (error) {
      throw new Error(
        `Error al insertar reglas: ${error.message}. Se guardaron ${reglasCreadas} de ${reglas.length}; ` +
          'vuelve a importar el mismo archivo para completar (las ya guardadas se cuentan como existentes).',
      )
    }
    reglasCreadas += data?.length ?? 0
  }

  return { ok: true, tecnicosCreados, reglasCreadas, yaExistentes, duplicadasEnArchivo, sinTecnico }
}

/**
 * Re-aplica la matriz de asignación a los servicios activos y actualiza
 * Supabase. Asigna las órdenes que ahora tienen técnico y libera (deja en null)
 * las que perdieron su regla. Devuelve el desglose.
 *
 * Con `distrito` se limita a la línea base de ese distrito; sin él recorre la
 * línea base de cada distrito. El motor no necesita saber de distritos: las
 * ciudades no se solapan, así que una regla de un distrito nunca cruza con un
 * servicio de otro.
 */
export async function reasignarServiciosActivos(distrito?: DistritoId): Promise<{
  asignadas: number
  desasignadas: number
}> {
  // 1. Línea(s) base a reasignar.
  let consultaLotes = supabase.from('lotes_carga').select('id').eq('es_linea_base', true)
  if (distrito) consultaLotes = consultaLotes.eq('distrito', distrito)
  const { data: lotes, error: loteError } = await consultaLotes

  if (loteError) throw new Error(`Error al obtener el despacho activo: ${loteError.message}`)
  if (!lotes || lotes.length === 0) return { asignadas: 0, desasignadas: 0 }

  // 2. Reglas activas de la matriz (paginado), una sola vez para todos los lotes.
  const { data: reglasData, error: reglasError } = await leerTodasLasFilas<ReglaRow>(
    (desde, hasta) =>
      supabase.from('reglas_asignacion').select('*').order('id').range(desde, hasta),
  )

  if (reglasError) throw new Error(`Error al obtener las reglas: ${reglasError.message}`)
  const reglas = reglasData.map(mapRegla)

  let asignadas = 0
  let desasignadas = 0
  for (const lote of lotes) {
    // 3. Servicios crudos del lote (paginado).
    const { data: servicios, error: serviciosError } = await leerTodasLasFilas<ServicioRow>(
      (desde, hasta) =>
        supabase
          .from('servicios')
          .select('*')
          .eq('lote_id', lote.id)
          .order('id')
          .range(desde, hasta),
    )

    if (serviciosError) {
      throw new Error(`Error al obtener los servicios: ${serviciosError.message}`)
    }

    // 4. Cruce en memoria (el motor preserva el orden entrada → salida).
    const asignados = aplicarMatrizAsignacion(servicios.map(mapServicio), reglas)

    // 5. Recolectar las filas cuyo técnico cambió (asignación o liberación).
    const filasActualizar: ServicioRow[] = []
    for (let i = 0; i < asignados.length; i++) {
      const tecnicoId = asignados[i].tecnico_id
      if (servicios[i].tecnico_id !== tecnicoId) {
        filasActualizar.push({ ...servicios[i], tecnico_id: tecnicoId })
        if (tecnicoId) asignadas++
        else desasignadas++
      }
    }

    // 6. Persistir en chunks de 200 (upsert sobre la PK `id`).
    for (const chunk of chunkArray(filasActualizar, TAMANO_LOTE_ACTUALIZACION)) {
      const { error } = await supabase.from('servicios').upsert(chunk, { onConflict: 'id' })
      if (error) throw new Error(`Error al reasignar servicios: ${error.message}`)
    }
  }

  return { asignadas, desasignadas }
}

/**
 * Devuelve las ciudades activas de los técnicos del distrito:
 * `{ [tecnicoId]: string[] }`. Solo se conservan ciudades del propio distrito.
 */
export async function getCiudadesActivas(
  distrito: DistritoId,
): Promise<Record<string, string[]>> {
  const [idsDistrito, { data, error }] = await Promise.all([
    idsTecnicosDelDistrito(distrito),
    leerTodasLasFilas<{ tecnico_id: string; ciudad: string }>((desde, hasta) =>
      supabase
        .from('tecnicos_ciudades')
        .select('tecnico_id, ciudad')
        .order('id')
        .range(desde, hasta),
    ),
  ])

  // Si la tabla aún no existe (migración pendiente), no romper la carga inicial.
  if (error) {
    console.warn('[MillaOps Hub] No se pudo leer tecnicos_ciudades:', error.message)
    return {}
  }

  const mapa: Record<string, string[]> = {}
  for (const fila of data) {
    if (!idsDistrito.has(fila.tecnico_id)) continue
    // Unifica variantes por mayúsculas/tildes/alias a la forma canónica del distrito.
    const canonica = canonicaEnDistrito(fila.ciudad, distrito)
    if (!canonica) continue
    const lista = (mapa[fila.tecnico_id] ??= [])
    if (!lista.includes(canonica)) lista.push(canonica)
  }
  return mapa
}

/**
 * Reemplaza la lista de ciudades activas de un técnico. Todas las ciudades se
 * validan (registradas y del distrito del técnico) y se canonizan ANTES de
 * borrar nada: con una sola ciudad inválida no se modifica la lista vigente.
 */
export async function guardarCiudadesActivasTecnico(
  tecnicoId: string,
  ciudadesEntrada: string[],
): Promise<void> {
  const distrito = await leerDistritoDeTecnico(tecnicoId)
  const ciudades = [
    ...new Set(ciudadesEntrada.map((c) => ciudadCanonicaDelDistrito(c, distrito))),
  ]

  const { error: delError } = await supabase
    .from('tecnicos_ciudades')
    .delete()
    .eq('tecnico_id', tecnicoId)

  if (delError) throw new Error(`Error al limpiar ciudades activas: ${delError.message}`)

  if (ciudades.length === 0) return

  const { error: insError } = await supabase.from('tecnicos_ciudades').insert(
    ciudades.map((ciudad) => ({ tecnico_id: tecnicoId, ciudad })),
  )
  if (insError) throw new Error(`Error al guardar ciudades activas: ${insError.message}`)
}

/**
 * Configura la cuadrilla de un técnico para una ciudad determinada con un
 * **reemplazo atómico limpio**: borra todas las reglas previas del técnico en
 * esa ciudad y vuelve a insertar el payload (sin duplicados internos).
 *
 * - Cuadrilla general (Carro): crea una regla `prioridad = 2`,
 *   `tipo_servicio = null` por cada barrio seleccionado y **traspasa** la
 *   cobertura general (quita la P2 de cualquier otro técnico en esos barrios).
 * - Cuadrilla flotante (Moto): crea una regla `prioridad = 1`,
 *   `tipo_servicio = nombreServicio` por cada combinación (barrio × servicio).
 *   **No toca** reglas de otros técnicos (la moto y el carro coexisten).
 *
 * Al final re-aplica la matriz al despacho activo y devuelve la cantidad de
 * reglas insertadas.
 */
export async function asignarCuadrilla(
  tecnicoId: string,
  ciudad: string,
  config: ConfigCuadrilla,
): Promise<number> {
  // Se persiste la forma canónica ("Toro Valle" y no "Toro"): la base guarda
  // texto crudo y el índice único compara cadenas, así que unificar aquí es lo
  // que evita filas duplicadas para la misma sucursal. Ciudad no registrada o
  // de otro distrito que el del técnico → error ANTES de cualquier escritura.
  const distrito = await leerDistritoDeTecnico(tecnicoId)
  const ciudadNombre = ciudadCanonicaDelDistrito(ciudad, distrito)
  // Una fila pertenece a esta sucursal solo si su ciudad resuelve a la misma
  // canónica DENTRO del distrito: los DELETE nunca alcanzan otro distrito.
  const esDeEstaSucursal = (ciudadFila: string) =>
    canonicaEnDistrito(ciudadFila, distrito) === ciudadNombre
  // Deduplicación estricta en memoria antes de tocar la base de datos.
  const barriosUnicos = Array.from(
    new Set(config.barrios.map((b) => b.trim()).filter((b) => b !== '')),
  )
  const serviciosUnicos = Array.from(
    new Set(config.servicios.map((s) => s.trim()).filter((s) => s !== '')),
  )

  // 1. Borrar TODAS las reglas previas de este técnico cuya ciudad resuelva a la
  //    misma sucursal canónica. `ilike('ciudad', ...)` solo cubría el texto
  //    literal, dejando vivas variantes como "Toro" cuando se guardaba
  //    "Toro Valle" (misma sucursal, otro string).
  const { data: reglasPropias, error: readPropiasError } = await supabase
    .from('reglas_asignacion')
    .select('id, ciudad')
    .eq('tecnico_id', tecnicoId)

  if (readPropiasError) {
    throw new Error(`Error al leer reglas propias: ${readPropiasError.message}`)
  }

  const idsPropias = (reglasPropias ?? [])
    .filter((r) => esDeEstaSucursal(r.ciudad))
    .map((r) => r.id)

  if (idsPropias.length > 0) {
    const { error: deleteError } = await supabase
      .from('reglas_asignacion')
      .delete()
      .in('id', idsPropias)

    if (deleteError) {
      console.error('[asignarCuadrilla] Error borrando reglas previas:', deleteError)
      throw new Error(`No se pudieron limpiar las reglas anteriores: ${deleteError.message}`)
    }
  }

  // 2. Traspaso (solo cuadrilla general): quitar la regla general (P2) de otros
  //    técnicos en los barrios seleccionados (1 barrio = 1 carro).
  if (config.modalidad === 'general' && barriosUnicos.length > 0) {
    // Se leen TODAS las filas paginando: PostgREST trunca en 1.000 y la matriz
    // ya supera ese tamaño, por lo que las reglas del dueño actual podían no
    // llegar a la vista y el traspaso se saltaba en silencio.
    const reglasExistentes = await leerTodasLasFilas<{
      id: string
      tecnico_id: string
      ciudad: string
      barrio: string | null
      tipo_servicio: string | null
    }>((desde, hasta) =>
      supabase
        .from('reglas_asignacion')
        .select('id, tecnico_id, ciudad, barrio, tipo_servicio')
        .order('id')
        .range(desde, hasta),
    )

    if (reglasExistentes.error) {
      throw new Error(`Error al leer reglas ajenas: ${reglasExistentes.error.message}`)
    }

    const barriosLimpios = new Set(barriosUnicos.map(limpiarBarrio))
    const idsAjenos = reglasExistentes.data
      .filter(
        (r) =>
          r.tecnico_id !== tecnicoId &&
          !r.tipo_servicio &&
          esDeEstaSucursal(r.ciudad) &&
          barriosLimpios.has(limpiarBarrio(r.barrio)),
      )
      .map((r) => r.id)

    if (idsAjenos.length > 0) {
      const { error: delAjenoError } = await supabase
        .from('reglas_asignacion')
        .delete()
        .in('id', idsAjenos)
      if (delAjenoError) throw new Error(`Error al traspasar barrios: ${delAjenoError.message}`)
    }
  }

  // 3. Construir el payload sin duplicados internos (claves de control).
  const registros: Array<{
    tecnico_id: string
    ciudad: string
    barrio: string
    tipo_servicio: string | null
    prioridad: number
  }> = []
  const clavesVistas = new Set<string>()

  if (config.modalidad === 'flotante') {
    for (const barrio of barriosUnicos) {
      for (const servicio of serviciosUnicos) {
        const keyCheck = claveTitularidad(ciudadNombre, barrio, servicio)
        if (clavesVistas.has(keyCheck)) continue
        clavesVistas.add(keyCheck)
        registros.push({
          tecnico_id: tecnicoId,
          ciudad: ciudadNombre,
          barrio: barrio.trim(),
          tipo_servicio: servicio.trim(),
          prioridad: 1,
        })
      }
    }
  } else {
    for (const barrio of barriosUnicos) {
      const keyCheck = claveTitularidad(ciudadNombre, barrio, null)
      if (clavesVistas.has(keyCheck)) continue
      clavesVistas.add(keyCheck)
      registros.push({
        tecnico_id: tecnicoId,
        ciudad: ciudadNombre,
        barrio: barrio.trim(),
        tipo_servicio: null,
        prioridad: 2,
      })
    }
  }

  // 4. Inserción secuencial en chunks de 200 (las filas previas ya se borraron
  //    y el array no tiene duplicados internos, así que .insert() no colisiona).
  for (const chunk of chunkArray(registros, 200)) {
    const { error: insertError } = await supabase.from('reglas_asignacion').insert(chunk)
    if (insertError) {
      console.error('[asignarCuadrilla] Error insertando chunk:', insertError, chunk[0])
      throw new Error(`Error insertando reglas: ${insertError.message}`)
    }
  }

  // 5. Nutrir el catálogo maestro con los barrios recién configurados: quien los
  //    asigne hoy debe poder recuperarlos mañana aunque se desasignen.
  await sincronizarCatalogoBarrios(
    distrito,
    registros.map((r) => ({ ciudad: r.ciudad, barrio: r.barrio })),
  )

  // 6. Re-aplicar la matriz al despacho activo del distrito y devolver el total.
  await reasignarServiciosActivos(distrito)
  return registros.length
}

/**
 * Libera las reglas territoriales que aún cuelgan de fichas convertidas en
 * **patrulla**. Por arquitectura la patrulla no tiene barrios propios: su
 * territorio es la unión de los barrios de sus operadores, así que cualquier
 * fila en `reglas_asignacion` a su nombre **bloquea** el índice P2
 * (`idx_regla_especialidad_unica`, 1 barrio = 1 carro) e impide que sus propios
 * operadores tomen esos barrios.
 *
 * Con `confirmar = false` solo calcula el impacto; con `true` ejecuta el borrado.
 * Devuelve el número de reglas que quedan (o quedarían) liberadas.
 */
export async function liberarReglasDePatrullas(confirmar: boolean): Promise<number> {
  const [tecnicosResult, reglasResult] = await Promise.all([
    leerTodasLasFilas<TecnicoRow>((desde, hasta) =>
      supabase.from('tecnicos').select('*').order('id').range(desde, hasta),
    ),
    leerTodasLasFilas<ReglaRow>((desde, hasta) =>
      supabase.from('reglas_asignacion').select('*').order('id').range(desde, hasta),
    ),
  ])

  if (tecnicosResult.error) {
    throw new Error(`Error al leer técnicos: ${tecnicosResult.error.message}`)
  }
  if (reglasResult.error) {
    throw new Error(`Error al leer reglas: ${reglasResult.error.message}`)
  }

  const patrullaIds = new Set(
    tecnicosResult.data.filter((t) => t.rol === 'patrulla').map((t) => t.id),
  )
  const idsADescongestionar = reglasResult.data
    .filter((r) => patrullaIds.has(r.tecnico_id))
    .map((r) => r.id)

  if (!confirmar || idsADescongestionar.length === 0) return idsADescongestionar.length

  for (const chunk of chunkArray(idsADescongestionar, TAMANO_LOTE_ACTUALIZACION)) {
    const { error } = await supabase.from('reglas_asignacion').delete().in('id', chunk)
    if (error) throw new Error(`Error al liberar reglas de patrullas: ${error.message}`)
  }

  return idsADescongestionar.length
}

/**
 * Persiste el resultado de una auditoría de cierres en la nube (histórico
 * multiusuario). `datos_resultado` es el objeto completo `ResultadoCierres`,
 * que Supabase serializa a JSONB.
 */
export async function guardarAuditoriaCierres(
  distrito: DistritoId,
  payload: Omit<AuditoriaCierresInsert, 'distrito'>,
): Promise<void> {
  const { error } = await supabase.from('auditorias_cierres').insert({ ...payload, distrito })
  if (error) throw new Error(`No se pudo guardar la auditoría: ${error.message}`)
}

/**
 * Devuelve la última auditoría guardada DEL DISTRITO (ordenada por
 * `created_at`), o `null` si no hay registros o la tabla aún no existe.
 */
export async function getUltimaAuditoriaCierres(
  distrito: DistritoId,
): Promise<AuditoriaCierresRow | null> {
  const { data, error } = await supabase
    .from('auditorias_cierres')
    .select('*')
    .eq('distrito', distrito)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (error) {
    console.warn('[MillaOps Hub] No se pudo leer auditorias_cierres:', error.message)
    return null
  }
  return data
}

// ---- Categorización dinámica de servicios (Intake) ----

/**
 * Devuelve todas las categorías con sus tipos de servicio resueltos en memoria.
 * El esquema no declara FK embebida usable por PostgREST, así que se leen ambas
 * tablas paginadas y se agrupan por `categoria_id`.
 */
export async function obtenerCategoriasServicios(): Promise<CategoriaConServicios[]> {
  const [categoriasResult, mapeosResult] = await Promise.all([
    leerTodasLasFilas<CategoriaRow>((desde, hasta) =>
      supabase.from('categorias_servicios').select('*').order('nombre').range(desde, hasta),
    ),
    leerTodasLasFilas<MapeoServicioRow>((desde, hasta) =>
      supabase.from('mapeo_servicios').select('*').order('tipo_solicitud').range(desde, hasta),
    ),
  ])

  if (categoriasResult.error) {
    throw new Error(`Error al obtener categorías: ${categoriasResult.error.message}`)
  }
  if (mapeosResult.error) {
    throw new Error(`Error al obtener el mapeo de servicios: ${mapeosResult.error.message}`)
  }

  const tiposPorCategoria = new Map<string, MapeoServicio[]>()
  for (const mapeo of mapeosResult.data) {
    const lista = tiposPorCategoria.get(mapeo.categoria_id) ?? []
    lista.push({
      tipo_solicitud: mapeo.tipo_solicitud,
      categoria_id: mapeo.categoria_id,
      updated_at: mapeo.updated_at,
    })
    tiposPorCategoria.set(mapeo.categoria_id, lista)
  }

  return categoriasResult.data.map((categoria) => ({
    id: categoria.id,
    nombre: categoria.nombre,
    modulo_destino: categoria.modulo_destino,
    color: categoria.color,
    activo_despacho: categoria.activo_despacho,
    created_at: categoria.created_at,
    tipos_servicio: tiposPorCategoria.get(categoria.id) ?? [],
  }))
}

/**
 * Mapa normalizado `limpiarTexto(tipo_solicitud)` → `categoria_id`.
 * Se usa para resolver el destino de una orden sin comparar cadenas crudas.
 */
export async function obtenerMapaCategorias(): Promise<Map<string, string>> {
  const { data, error } = await leerTodasLasFilas<MapeoServicioRow>((desde, hasta) =>
    supabase.from('mapeo_servicios').select('*').order('tipo_solicitud').range(desde, hasta),
  )

  if (error) throw new Error(`Error al obtener el mapeo de servicios: ${error.message}`)

  const mapa = new Map<string, string>()
  for (const fila of data) {
    mapa.set(limpiarTexto(fila.tipo_solicitud), fila.categoria_id)
  }
  return mapa
}

/** Reasigna (o crea) el mapeo de un tipo de solicitud hacia otra categoría. */
export async function actualizarCategoriaServicio(
  tipoSolicitud: string,
  nuevaCategoriaId: string,
): Promise<void> {
  const tipo = tipoSolicitud.trim()
  const categoriaId = nuevaCategoriaId.trim()
  if (!tipo) throw new Error('El tipo de solicitud no puede estar vacío.')
  if (!categoriaId) throw new Error('La categoría destino no es válida.')

  const { error } = await supabase.from('mapeo_servicios').upsert(
    {
      tipo_solicitud: tipo,
      categoria_id: categoriaId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'tipo_solicitud' },
  )

  if (error) {
    throw new Error(`No se pudo reasignar "${tipo}": ${error.message}`)
  }
}

/** Crea una categoría nueva (activa en despacho por defecto). */
export async function crearCategoria(
  nombre: string,
  moduloDestino: string,
  color: string,
): Promise<CategoriaServicio> {
  const nombreLimpio = nombre.trim()
  if (!nombreLimpio) throw new Error('El nombre de la categoría no puede estar vacío.')

  const fila: CategoriaInsert = {
    nombre: nombreLimpio,
    modulo_destino: moduloDestino.trim() || 'centro_mando',
  }
  const colorLimpio = color.trim()
  if (colorLimpio) fila.color = colorLimpio

  const { data, error } = await supabase
    .from('categorias_servicios')
    .insert(fila)
    .select('*')
    .single()

  if (error) throw new Error(`No se pudo crear la categoría: ${error.message}`)
  if (!data) throw new Error('No se recibió confirmación al crear la categoría.')

  return {
    id: data.id,
    nombre: data.nombre,
    modulo_destino: data.modulo_destino,
    color: data.color,
    activo_despacho: data.activo_despacho,
    created_at: data.created_at,
  }
}

/**
 * Set de claves normalizadas (`limpiarTexto(tipo_solicitud)`) cuyo mapeo apunta
 * a una categoría con `activo_despacho !== true`. El intake las omite; los tipos
 * sin mapeo NO aparecen aquí (fail-open: entran al despacho).
 */
export async function obtenerTiposNoDespachables(): Promise<Set<string>> {
  const categorias = await obtenerCategoriasServicios()

  const excluidas = new Set(
    categorias.filter((categoria) => categoria.activo_despacho !== true).map((c) => c.id),
  )

  const claves = new Set<string>()
  for (const categoria of categorias) {
    if (!excluidas.has(categoria.id)) continue
    for (const mapeo of categoria.tipos_servicio) {
      const clave = limpiarTexto(mapeo.tipo_solicitud)
      if (clave) claves.add(clave)
    }
  }
  return claves
}

// ---- Control de Instalaciones y Puertos ----

const TIPOS_NOVEDAD: readonly TipoNovedadInstalacion[] = [
  'pendiente_puerto',
  'ampliacion_nap',
  'sin_cobertura',
  'cliente_no_contacta',
  'otra',
]

const ESTADOS_GESTION: readonly EstadoGestionNovedad[] = ['pendiente', 'en_gestion', 'resuelto']

/** Tolera valores fuera de dominio (fila editada a mano): cae a `otra`. */
function normalizarTipoNovedad(valor: string | null): TipoNovedadInstalacion {
  return TIPOS_NOVEDAD.includes(valor as TipoNovedadInstalacion)
    ? (valor as TipoNovedadInstalacion)
    : 'otra'
}

/** Tolera valores fuera de dominio: cae a `pendiente` (estado inicial). */
function normalizarEstadoGestion(valor: string | null): EstadoGestionNovedad {
  return ESTADOS_GESTION.includes(valor as EstadoGestionNovedad)
    ? (valor as EstadoGestionNovedad)
    : 'pendiente'
}

function mapNovedadInstalacion(row: NovedadInstalacionRow): NovedadInstalacion {
  return {
    orden_id: row.orden_id,
    tipo_novedad: normalizarTipoNovedad(row.tipo_novedad),
    caja_nap: row.caja_nap ?? undefined,
    comentario: row.comentario ?? undefined,
    estado_gestion: normalizarEstadoGestion(row.estado_gestion),
    usuario: row.usuario ?? undefined,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

/**
 * Carga TODAS las novedades de instalación indexadas por número de orden.
 *
 * Tolerante a fallos: si la migración aún no se ejecutó (tabla inexistente),
 * devuelve un mapa vacío y registra el aviso, en lugar de romper el módulo.
 */
export async function obtenerNovedadesInstalaciones(): Promise<Map<string, NovedadInstalacion>> {
  const resultado = await leerTodasLasFilas<NovedadInstalacionRow>((desde, hasta) =>
    supabase.from('novedades_instalaciones').select('*').order('orden_id').range(desde, hasta),
  )

  const mapa = new Map<string, NovedadInstalacion>()
  if (resultado.error) {
    console.warn('[obtenerNovedadesInstalaciones] Novedades no disponibles:', resultado.error.message)
    return mapa
  }

  for (const fila of resultado.data) {
    mapa.set(fila.orden_id, mapNovedadInstalacion(fila))
  }
  return mapa
}

/**
 * Crea o reemplaza la novedad de una orden (upsert por `orden_id`).
 *
 * Una orden tiene una sola novedad vigente: guardar de nuevo sobrescribe tipo,
 * caja, comentario y estado. `created_at` se preserva del registro original
 * (solo lo fija la base de datos al insertar; en actualizaciones no se envía).
 */
export async function guardarNovedadInstalacion(
  novedad: EntradaNovedadInstalacion,
): Promise<NovedadInstalacion> {
  const ordenId = novedad.orden_id.trim()
  if (!ordenId) throw new Error('La orden no puede estar vacía al registrar la novedad.')

  const cajaNap = novedad.caja_nap?.trim() ?? ''
  const comentario = novedad.comentario?.trim() ?? ''
  const usuario = novedad.usuario?.trim() ?? ''

  const fila: NovedadInstalacionInsert = {
    orden_id: ordenId,
    tipo_novedad: novedad.tipo_novedad,
    caja_nap: cajaNap || null,
    comentario: comentario || null,
    estado_gestion: novedad.estado_gestion,
    usuario: usuario || null,
    updated_at: new Date().toISOString(),
  }

  const { data, error } = await supabase
    .from('novedades_instalaciones')
    .upsert(fila, { onConflict: 'orden_id', ignoreDuplicates: false })
    .select('*')
    .single()

  if (error) throw new Error(`No se pudo guardar la novedad de la orden ${ordenId}: ${error.message}`)
  if (!data) throw new Error('No se recibió confirmación al guardar la novedad.')

  return mapNovedadInstalacion(data)
}

/** Elimina la novedad de una orden (cuando el bloqueo quedó superado). */
export async function eliminarNovedadInstalacion(ordenId: string): Promise<void> {
  const clave = ordenId.trim()
  if (!clave) throw new Error('La orden no puede estar vacía al eliminar la novedad.')

  const { error } = await supabase.from('novedades_instalaciones').delete().eq('orden_id', clave)
  if (error) throw new Error(`No se pudo eliminar la novedad de la orden ${clave}: ${error.message}`)
}

/** Nombre canónico de la categoría que se enruta al Control de Instalaciones. */
export const CATEGORIA_INSTALACIONES = 'Instalaciones y Traslados'

/** Nombre canónico de la categoría de la que se auditan los cierres. */
export const CATEGORIA_SERVICIOS_TECNICOS = 'Servicios Técnicos'

/**
 * Claves normalizadas de la categoría "Servicios Técnicos".
 *
 * Devuelve un set vacío si la categoría no existe (migración pendiente): el
 * parser lo interpreta como "sin filtro" y trabaja sobre TODOS los cierres,
 * lo que evita perder ejecuciones por un problema de clasificación.
 */
export async function obtenerTiposCierresTecnicos(): Promise<Set<string>> {
  const categorias = await obtenerCategoriasServicios()
  const objetivo = limpiarTexto(CATEGORIA_SERVICIOS_TECNICOS)
  const categoria = categorias.find((c) => limpiarTexto(c.nombre) === objetivo)

  const claves = new Set<string>()
  if (!categoria) return claves
  for (const mapeo of categoria.tipos_servicio) {
    const clave = limpiarTexto(mapeo.tipo_solicitud)
    if (clave) claves.add(clave)
  }
  return claves
}

/**
 * Tipos de servicio (`limpiarTexto(tipo_solicitud)`) que pertenecen a la
 * categoría "Instalaciones y Traslados". El intake los desvía al módulo de
 * instalaciones en lugar de persistirlos en `servicios` (protege la cuota).
 *
 * Si la categoría no existe (migración de categorización pendiente) devuelve un
 * set vacío: el intake sigue funcionando y esas órdenes se omiten como antes.
 */
export async function obtenerTiposInstalaciones(): Promise<Set<string>> {
  const categorias = await obtenerCategoriasServicios()
  const objetivo = limpiarTexto(CATEGORIA_INSTALACIONES)
  const categoria = categorias.find((c) => limpiarTexto(c.nombre) === objetivo)

  const claves = new Set<string>()
  if (!categoria) return claves
  for (const mapeo of categoria.tipos_servicio) {
    const clave = limpiarTexto(mapeo.tipo_solicitud)
    if (clave) claves.add(clave)
  }
  return claves
}

// ---- Persistencia cíclica de instalaciones ----

// Las instalaciones rondan las ~355 filas: lotes más pequeños que el despacho
// mantienen el payload de cada inserción bien por debajo del límite de Supabase.
const TAMANO_LOTE_INSTALACIONES = 100

function mapInstalacion(row: InstalacionRow): ServicioNuevo {
  return {
    numero_orden: row.orden_id,
    ciudad: row.ciudad,
    barrio: row.barrio ?? '',
    direccion: row.direccion ?? undefined,
    tipo_servicio: row.tipo_servicio ?? '',
    nombre_cliente: row.cliente_nombre ?? undefined,
    telefono_cliente: row.telefono ?? undefined,
    dias_antiguedad: row.dias_abierta ?? 0,
    // La tabla no guarda fecha de creación ni estado Sigma: el tablero de
    // instalaciones solo usa estos campos, y ninguno afecta a la asignación.
    fecha_creacion: row.created_at,
    tecnico_id: null,
    estado: 'ABIERTO',
  }
}

/** Resultado de reemplazar un silo (instalaciones o cierres) de un distrito. */
export interface ResultadoReemplazoSilo {
  /** `true` si no se tocó nada (conjunto vacío): se conserva lo vigente. */
  omitido: boolean
  insertadas: number
  /** Filas anteriores del distrito retiradas tras insertar las nuevas. */
  retiradas: number
}

type TablaSilo = 'servicios_instalaciones' | 'servicios_cierres'

/**
 * Ids de las filas de un silo que pertenecen al distrito. La pertenencia se
 * decide en memoria con `esCiudadDeDistrito` (no con `.in('ciudad', …)`) para
 * reconocer también filas antiguas guardadas con alias o prefijo de operación.
 */
async function idsDelSiloEnDistrito(tabla: TablaSilo, distrito: DistritoId): Promise<string[]> {
  const resultado = await leerTodasLasFilas<{ id: string; ciudad: string }>((desde, hasta) =>
    supabase.from(tabla).select('id, ciudad').order('id').range(desde, hasta),
  )
  if (resultado.error) {
    throw new Error(`No se pudo leer ${tabla}: ${resultado.error.message}`)
  }
  return resultado.data.filter((f) => esCiudadDeDistrito(f.ciudad, distrito)).map((f) => f.id)
}

async function borrarIdsDelSilo(tabla: TablaSilo, ids: string[]): Promise<void> {
  for (const chunk of chunkArray(ids, TAMANO_LOTE_BORRADO)) {
    const { error } = await supabase.from(tabla).delete().in('id', chunk)
    if (error) throw new Error(error.message)
  }
}

/**
 * Reemplazo de un silo CONFINADO AL DISTRITO, sin pérdida de datos:
 *   0. Protecciones: vacío → no se toca nada; filas de otro distrito → error.
 *   1. Lee los ids vigentes del distrito.
 *   2. Inserta lo nuevo por bloques. Si falla, retira lo insertado y lo
 *      vigente queda intacto.
 *   3. Retira los ids anteriores del distrito.
 * Una caída entre 2 y 3 deja duplicados temporales de ESE distrito (nunca un
 * hueco); la siguiente carga los limpia. Los demás distritos no se tocan.
 * La tabla no tiene restricciones únicas sobre `orden_id` (solo PK `id`), así
 * que insertar antes de borrar no choca.
 */
async function reemplazarSiloDistrito<T extends { ciudad: string }>(
  tabla: TablaSilo,
  distrito: DistritoId,
  items: T[],
  aFila: (item: T) => InstalacionInsert | CierreInsert,
  tamanoLote: number,
  etiqueta: string,
): Promise<ResultadoReemplazoSilo> {
  if (items.length === 0) return { omitido: true, insertadas: 0, retiradas: 0 }
  validarPertenenciaDistrito(items, distrito, etiqueta)

  const anteriores = await idsDelSiloEnDistrito(tabla, distrito)

  const nuevos: string[] = []
  try {
    for (const chunk of chunkArray(items.map(aFila), tamanoLote)) {
      const { data, error } = await supabase.from(tabla).insert(chunk).select('id')
      if (error) throw new Error(error.message)
      for (const fila of data ?? []) nuevos.push(fila.id)
    }
  } catch (error) {
    // Mejor esfuerzo: retirar lo recién insertado para no dejar mezcla.
    try {
      await borrarIdsDelSilo(tabla, nuevos)
    } catch {
      console.warn(`[${tabla}] No se pudieron retirar ${nuevos.length} filas parciales.`)
    }
    const detalle = error instanceof Error ? error.message : String(error)
    throw new Error(
      `No se pudo cargar ${etiqueta} de ${getDistrito(distrito).nombre}: ${detalle}. ` +
        'Se conserva el conjunto anterior.',
    )
  }

  try {
    await borrarIdsDelSilo(tabla, anteriores)
  } catch (error) {
    const detalle = error instanceof Error ? error.message : String(error)
    throw new Error(
      `${etiqueta} de ${getDistrito(distrito).nombre} cargadas, pero no se pudieron retirar ` +
        `las ${anteriores.length} anteriores (${detalle}); se limpiarán en la próxima carga.`,
    )
  }

  return { omitido: false, insertadas: nuevos.length, retiradas: anteriores.length }
}

/**
 * Carga las órdenes de instalación persistidas DEL DISTRITO (para sobrevivir
 * un F5). La tabla no tiene columna de distrito: se deriva de la ciudad.
 *
 * Tolerante a fallos: si la migración aún no se ejecutó devuelve `[]` y avisa
 * por consola, igual que el resto de tablas opcionales del Hub.
 */
export async function obtenerInstalacionesActivas(
  distrito: DistritoId,
): Promise<ServicioNuevo[]> {
  const resultado = await leerTodasLasFilas<InstalacionRow>((desde, hasta) =>
    supabase.from('servicios_instalaciones').select('*').order('orden_id').range(desde, hasta),
  )

  if (resultado.error) {
    console.warn(
      '[obtenerInstalacionesActivas] Instalaciones no disponibles:',
      resultado.error.message,
    )
    return []
  }

  return resultado.data
    .filter((fila) => esCiudadDeDistrito(fila.ciudad, distrito))
    .map(mapInstalacion)
}

/**
 * Reemplazo cíclico del conjunto de instalaciones DEL DISTRITO: el tablero
 * refleja el último reporte cargado para ese distrito, sin historial, y nunca
 * toca las instalaciones de otro distrito. Ver `reemplazarSiloDistrito`.
 */
export async function reemplazarInstalacionesActivas(
  distrito: DistritoId,
  instalaciones: ServicioNuevo[],
): Promise<ResultadoReemplazoSilo> {
  // Se construyen explícitamente solo las columnas de la tabla: `fecha_cierre`
  // y `tecnico_sigma` son informativos del reporte y no se persisten aquí.
  return reemplazarSiloDistrito(
    'servicios_instalaciones',
    distrito,
    instalaciones,
    (servicio): InstalacionInsert => ({
      orden_id: servicio.numero_orden,
      ciudad: servicio.ciudad,
      barrio: servicio.barrio || null,
      direccion: servicio.direccion ?? null,
      cliente_nombre: servicio.nombre_cliente ?? null,
      telefono: servicio.telefono_cliente ?? null,
      tipo_servicio: servicio.tipo_servicio || null,
      dias_abierta: servicio.dias_antiguedad,
    }),
    TAMANO_LOTE_INSTALACIONES,
    'las instalaciones',
  )
}

// ---- Cierres técnicos (ventana deslizante de 7 días) ----

const TAMANO_LOTE_CIERRES = 100

function mapCierre(row: CierreRow): CierreTecnico {
  return {
    numero_orden: row.orden_id,
    ciudad: row.ciudad,
    barrio: row.barrio ?? '',
    direccion: row.direccion ?? undefined,
    tipo_servicio: row.tipo_servicio ?? '',
    nombre_cliente: row.cliente_nombre ?? undefined,
    telefono_cliente: row.telefono ?? undefined,
    dias_antiguedad: row.dias_abierta ?? 0,
    // La tabla no guarda la fecha de apertura: se usa la de cierre, que es el
    // eje de tiempo de este módulo.
    fecha_creacion: row.fecha_cierre,
    tecnico_id: null,
    estado: 'CERRADO',
    fecha_cierre: row.fecha_cierre.slice(0, 10),
    tecnico_cierre: row.tecnico_cierre ?? undefined,
  }
}

/**
 * Carga los cierres de la última ventana (7 días) persistidos en Supabase.
 *
 * Tolerante a fallos: si la migración aún no se ejecutó devuelve `[]` y avisa
 * por consola, igual que el resto de tablas opcionales del Hub.
 */
export async function obtenerCierresRecientes(distrito: DistritoId): Promise<CierreTecnico[]> {
  const resultado = await leerTodasLasFilas<CierreRow>((desde, hasta) =>
    supabase
      .from('servicios_cierres')
      .select('*')
      .order('fecha_cierre', { ascending: false })
      .range(desde, hasta),
  )

  if (resultado.error) {
    console.warn('[obtenerCierresRecientes] Cierres no disponibles:', resultado.error.message)
    return []
  }

  return resultado.data
    .filter((fila) => esCiudadDeDistrito(fila.ciudad, distrito))
    .map(mapCierre)
}

/**
 * Reemplazo del paquete de cierres DEL DISTRITO (ventana de 7 días). Nunca
 * toca los cierres de otro distrito. Ver `reemplazarSiloDistrito`.
 *
 * El recorte a 7 días ocurre en el parser; aquí se persiste tal cual para que
 * la pantalla y la base reflejen exactamente la misma ventana.
 */
export async function reemplazarCierresRecientes(
  distrito: DistritoId,
  cierres: CierreTecnico[],
): Promise<ResultadoReemplazoSilo> {
  return reemplazarSiloDistrito(
    'servicios_cierres',
    distrito,
    cierres,
    (cierre): CierreInsert => ({
      orden_id: cierre.numero_orden,
      ciudad: cierre.ciudad,
      barrio: cierre.barrio || null,
      direccion: cierre.direccion ?? null,
      cliente_nombre: cierre.nombre_cliente ?? null,
      telefono: cierre.telefono_cliente ?? null,
      tipo_servicio: cierre.tipo_servicio || null,
      dias_abierta: cierre.dias_antiguedad,
      fecha_cierre: cierre.fecha_cierre.slice(0, 10),
      tecnico_cierre: cierre.tecnico_cierre ?? null,
    }),
    TAMANO_LOTE_CIERRES,
    'los cierres',
  )
}
