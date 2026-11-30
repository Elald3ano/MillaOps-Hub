import { differenceInCalendarDays } from 'date-fns'
import * as XLSX from 'xlsx'
import type { CierreTecnico, FilaMatrizImport, ServicioNuevo } from '../types'
import { limpiarTexto } from '../lib/normalizer'
import { canonicaEnDistrito, ciudadExcluidaEn, esCiudadDeDistrito } from '../config/distritos'
import type { ExclusionesConfig } from './intake/fuente'
import type { DistritoId } from '../config/distritos'

/** Distrito por defecto del parser: el operativo actual (comportamiento histórico). */
const DISTRITO_POR_DEFECTO: DistritoId = 'cali_sur'

// Campos que pueden venir mapeados desde las columnas del Excel (reporte Sigma).
type CampoExcel =
  | 'numero_orden'
  | 'ciudad'
  | 'barrio'
  | 'direccion'
  | 'tipo_servicio'
  | 'nombre_cliente'
  | 'telefono_cliente'
  | 'referencia_pago'
  | 'identificacion'
  | 'estado_sigma'
  | 'tecnico_sigma'
  | 'fecha_cierre'
  | 'fecha_creacion'
  | 'dias_antiguedad'

const CAMPOS_REQUERIDOS: readonly CampoExcel[] = [
  'numero_orden',
  'ciudad',
  'barrio',
  'tipo_servicio',
  'fecha_creacion',
]

// Días entre 1899-12-30 (época del sistema de fechas 1900 de Excel) y
// 1970-01-01 (época Unix), en UTC. Corrección estándar para fechas seriales.
const EXCEL_EPOCH_OFFSET_DAYS = 25569
const MS_POR_DIA = 86_400_000

/** Normaliza un encabezado para compararlo: sin tildes, minúsculas, sin símbolos. */
function normalizarClave(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

/** Mapea un encabezado normalizado (sin tildes, minúsculas, sin símbolos) a un campo. */
function mapearColumna(clave: string): CampoExcel | null {
  // numero_orden ← "Servicio" | "Nro orden" | "Orden"
  if (
    clave === 'servicio' ||
    clave === 'orden' ||
    clave === 'nroorden' ||
    clave === 'numeroorden' ||
    clave === 'noorden' ||
    clave === 'numorden'
  ) {
    return 'numero_orden'
  }
  // ciudad ← "Sucursal" | "Ciudad"
  if (clave === 'sucursal' || clave === 'ciudad' || clave === 'municipio') return 'ciudad'
  // tipo_servicio ← "Tipo de solicitud" | "Solicitud" | "Item"
  if (
    clave === 'tipodesolicitud' ||
    clave === 'tipodeservicio' ||
    clave === 'solicitud' ||
    clave === 'item' ||
    clave === 'trabajo' ||
    clave === 'tipotrabajo'
  ) {
    return 'tipo_servicio'
  }
  // barrio ← "Barrio"
  if (clave === 'barrio' || clave === 'sector') return 'barrio'
  // direccion ← "Dirección"
  if (clave === 'direccion' || clave === 'dir') return 'direccion'
  // nombre_cliente ← "Nombre" | "Cliente"
  if (clave === 'nombre' || clave === 'cliente') return 'nombre_cliente'
  // telefono_cliente ← "Teléfono" | "Celular"
  if (clave === 'telefono' || clave === 'celular') return 'telefono_cliente'
  // referencia_pago ← "Referencia de pago" | "Referencia"
  if (clave === 'referenciadepago' || clave === 'referencia') return 'referencia_pago'
  // identificacion ← "Identificación" | "Cédula"
  if (clave === 'identificacion' || clave === 'cedula') return 'identificacion'
  // estado_sigma ← "Estado en Sigma" | "Estado"
  if (clave === 'estadoensigma' || clave === 'estado') return 'estado_sigma'
  // tecnico_sigma ← "Técnico" (informativo; NO confundir con "¿De dónde sale el técnico?").
  if (clave === 'tecnico' || clave === 'tecnicotecnico') return 'tecnico_sigma'
  // dias_antiguedad ← "Días abierta"
  if (clave.includes('diasabiert') || clave === 'antiguedad') return 'dias_antiguedad'
  // fecha_cierre ← "Fecha de cierre" y variantes (debe ir ANTES de fecha_creacion)
  if (
    clave.includes('fechacierre') ||
    clave.includes('fechadecierre') ||
    clave === 'cierrefecha'
  ) {
    return 'fecha_cierre'
  }
  // fecha_creacion ← "Fecha de creación" y variantes
  if (
    clave === 'fecha' ||
    (clave.includes('fecha') && clave.includes('creacion')) ||
    clave.includes('fecharecepcion') ||
    clave.includes('fechaapertura')
  ) {
    return 'fecha_creacion'
  }
  return null
}

/** Construye una fecha local a medianoche validando rangos y desbordes. */
function crearFechaLocal(anio: number, mes: number, dia: number): Date | null {
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null
  const fecha = new Date(anio, mes - 1, dia)
  if (fecha.getMonth() !== mes - 1 || fecha.getDate() !== dia) return null
  return fecha
}

/** Convierte un serial numérico de Excel a una fecha local. */
function serialExcelADate(serial: number): Date | null {
  if (!Number.isFinite(serial)) return null
  const ms = Math.round((serial - EXCEL_EPOCH_OFFSET_DAYS) * MS_POR_DIA)
  const utc = new Date(ms)
  return crearFechaLocal(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate())
}

/** Parsea una celda de fecha en formatos mixtos (serial numérico o texto). */
function parsearFecha(valor: unknown): Date | null {
  if (valor instanceof Date) return valor

  if (typeof valor === 'number') return serialExcelADate(valor)

  if (typeof valor === 'string') {
    const texto = valor.trim()
    if (!texto) return null

    // YYYY-MM-DD o YYYY/MM/DD
    const iso = texto.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/)
    if (iso) return crearFechaLocal(Number(iso[1]), Number(iso[2]), Number(iso[3]))

    // DD/MM/YYYY o DD-MM-YYYY
    const dmy = texto.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/)
    if (dmy) return crearFechaLocal(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]))

    // Fallback: Date.parse nativo
    const parseado = new Date(texto)
    return Number.isNaN(parseado.getTime()) ? null : parseado
  }

  return null
}

/** Devuelve el valor crudo de una celda o `undefined` si no hay índice. */
function obtenerValor(fila: readonly unknown[], indice: number | undefined): unknown {
  return indice === undefined ? undefined : fila[indice]
}

/** Devuelve el valor de una celda como texto limpio (trim). */
function obtenerTexto(fila: readonly unknown[], indice: number | undefined): string {
  const valor = obtenerValor(fila, indice)
  if (valor === null || valor === undefined) return ''
  return String(valor).trim()
}

/** Parsea una celda de "Días abierta" como número entero, o `null` si no es válida. */
function parsearDias(valor: unknown): number | null {
  if (typeof valor === 'number' && Number.isFinite(valor)) return Math.round(valor)
  if (typeof valor === 'string') {
    const texto = valor.trim()
    if (!texto) return null
    const numero = Number(texto.replace(',', '.'))
    return Number.isFinite(numero) ? Math.round(numero) : null
  }
  return null
}

/**
 * Selecciona la hoja de datos: prioriza la pestaña cuyo nombre contenga
 * "servicio"; si no, toma la primera hoja con datos tabulares.
 */
function seleccionarHoja(workbook: XLSX.WorkBook): XLSX.WorkSheet | null {
  const nombres = workbook.SheetNames
  if (nombres.length === 0) return null

  const hojaServicio = nombres.find((nombre) => nombre.toLowerCase().includes('servicio'))
  if (hojaServicio) {
    const hoja = workbook.Sheets[hojaServicio]
    if (hoja) return hoja
  }

  for (const nombre of nombres) {
    const hoja = workbook.Sheets[nombre]
    if (hoja && XLSX.utils.sheet_to_json<unknown[]>(hoja, { header: 1 }).length > 1) {
      return hoja
    }
  }

  return workbook.Sheets[nombres[0]] ?? null
}

export type EstadoSigmaNormalizado = 'abierta' | 'cerrada' | 'desconocida'

/** Clasifica el texto de "Estado en Sigma" (insensible a mayúsculas/espacios). */
export function clasificarEstadoSigma(estado: string | undefined): EstadoSigmaNormalizado {
  const clave = normalizarClave(estado ?? '')
  if (!clave) return 'abierta' // vacío ⇒ retrocompatible: se trata como abierta
  if (clave === 'cerrada' || clave === 'cerrado') return 'cerrada'
  if (clave === 'nueva' || clave === 'pendiente') return 'abierta'
  return 'desconocida'
}

/**
 * ¿La orden está explícitamente en estado "Nueva" o "Pendiente" en Sigma?
 *
 * A diferencia de `clasificarEstadoSigma` (que trata el vacío como abierta por
 * retrocompatibilidad), aquí solo cuenta el texto literal: el Control de
 * Instalaciones debe listar órdenes con estado conocido, no las de estado
 * vacío o desconocido.
 */
export function estaNuevaOPendiente(estado: string | undefined): boolean {
  const clave = normalizarClave(estado ?? '')
  return clave === 'nueva' || clave === 'pendiente'
}

/**
 * Recorre las filas del reporte Sigma y construye TODOS los servicios (abiertos
 * y cerrados) sin clasificarlos. Es la base compartida por las API públicas.
 */
async function parseServiciosInterno(
  file: File,
  ciudadFiltro?: string,
  distrito: DistritoId = DISTRITO_POR_DEFECTO,
): Promise<{ servicios: ServicioNuevo[]; descartadas: number; excluidas: ExclusionesConfig }> {
  const buffer = await file.arrayBuffer()
  const workbook = XLSX.read(buffer, { type: 'array' })

  const hoja = seleccionarHoja(workbook)
  if (!hoja) return { servicios: [], descartadas: 0, excluidas: sinExclusiones() }

  const filas = XLSX.utils.sheet_to_json<unknown[]>(hoja, {
    header: 1,
    defval: '',
    raw: true,
    blankrows: false,
  })

  if (filas.length === 0) return { servicios: [], descartadas: 0, excluidas: sinExclusiones() }

  const encabezados = filas[0] ?? []

  // Mapear encabezados a campos del dominio (primer encabezado que coincida).
  const indicePorCampo = new Map<CampoExcel, number>()
  encabezados.forEach((celda, idx) => {
    if (typeof celda !== 'string') return
    const campo = mapearColumna(normalizarClave(celda))
    if (campo && !indicePorCampo.has(campo)) indicePorCampo.set(campo, idx)
  })

  const faltantes = CAMPOS_REQUERIDOS.filter((campo) => !indicePorCampo.has(campo))
  if (faltantes.length > 0) {
    throw new Error(`Faltan columnas requeridas en el archivo: ${faltantes.join(', ')}`)
  }

  const ciudadFiltroNormalizada = ciudadFiltro
    ? limpiarTexto(canonicaEnDistrito(ciudadFiltro, distrito) || ciudadFiltro)
    : ''

  const servicios: ServicioNuevo[] = []
  let descartadas = 0
  const excluidas = sinExclusiones()
  const conteoExcluidas = new Map<string, number>()

  for (let i = 1; i < filas.length; i++) {
    const fila = filas[i] ?? []

    const numeroOrden = obtenerTexto(fila, indicePorCampo.get('numero_orden'))
    const ciudadCruda = obtenerTexto(fila, indicePorCampo.get('ciudad'))
    const barrio = obtenerTexto(fila, indicePorCampo.get('barrio'))
    const tipoServicio = obtenerTexto(fila, indicePorCampo.get('tipo_servicio'))
    const direccion = obtenerTexto(fila, indicePorCampo.get('direccion'))
    const nombreCliente = obtenerTexto(fila, indicePorCampo.get('nombre_cliente'))
    const telefonoCliente = obtenerTexto(fila, indicePorCampo.get('telefono_cliente'))
    const referenciaPago = obtenerTexto(fila, indicePorCampo.get('referencia_pago'))
    const identificacion = obtenerTexto(fila, indicePorCampo.get('identificacion'))
    const estadoSigma = obtenerTexto(fila, indicePorCampo.get('estado_sigma'))
    const tecnicoSigma = obtenerTexto(fila, indicePorCampo.get('tecnico_sigma'))

    // Ignorar filas sin datos mínimos
    if (!numeroOrden || !ciudadCruda || !barrio || !tipoServicio) continue

    // Lista blanca de jurisdicción del distrito: descarta órdenes de zonas
    // ajenas. Ignora el prefijo de operación ("Legon · ") y resuelve alias.
    // Las excluidas por configuración (Villa Rica en cali_sur) se cuentan
    // aparte: no son una anomalía del archivo.
    if (!esCiudadDeDistrito(ciudadCruda, distrito)) {
      const excluida = ciudadExcluidaEn(ciudadCruda, distrito)
      if (excluida) {
        excluidas.total++
        conteoExcluidas.set(excluida, (conteoExcluidas.get(excluida) ?? 0) + 1)
      } else {
        descartadas++
      }
      continue
    }

    // Se persiste el nombre canónico ("Legon · Tulua" → "Tulua",
    // "El Placer - Cerrito" → "Cerrito") para que la ciudad cruce con las
    // reglas de `reglas_asignacion`, que usan siempre la forma canónica.
    const ciudad = canonicaEnDistrito(ciudadCruda, distrito)

    // Filtro opcional por ciudad contra la sucursal canónica.
    if (ciudadFiltroNormalizada && limpiarTexto(ciudad) !== ciudadFiltroNormalizada) continue

    const fechaCreacion = parsearFecha(obtenerValor(fila, indicePorCampo.get('fecha_creacion')))
    if (!fechaCreacion) continue

    const fechaCierre = parsearFecha(obtenerValor(fila, indicePorCampo.get('fecha_cierre')))

    // "Días abierta": se lee directo si es número; si no, se calcula desde la fecha.
    const diasDesdeExcel = parsearDias(obtenerValor(fila, indicePorCampo.get('dias_antiguedad')))
    const diasAntiguedad = diasDesdeExcel ?? differenceInCalendarDays(new Date(), fechaCreacion)

    servicios.push({
      numero_orden: numeroOrden,
      ciudad,
      barrio,
      direccion: direccion || undefined,
      tipo_servicio: tipoServicio,
      nombre_cliente: nombreCliente || undefined,
      telefono_cliente: telefonoCliente || undefined,
      referencia_pago: referenciaPago || undefined,
      identificacion: identificacion || undefined,
      estado_sigma: estadoSigma || undefined,
      tecnico_sigma: tecnicoSigma || undefined,
      fecha_cierre: fechaCierre ? fechaCierre.toISOString() : undefined,
      fecha_creacion: fechaCreacion.toISOString(),
      dias_antiguedad: diasAntiguedad,
      tecnico_id: null,
      estado: 'ABIERTO',
    })
  }

  excluidas.ciudades = [...conteoExcluidas.keys()].sort((a, b) => a.localeCompare(b))
  return { servicios, descartadas, excluidas }
}

function sinExclusiones(): ExclusionesConfig {
  return { total: 0, ciudades: [] }
}

export interface ParseoSigma {
  abiertos: ServicioNuevo[]
  cerrados: ServicioNuevo[]
  /**
   * Órdenes de instalación (estado 'Nueva'/'Pendiente' + categoría
   * "Instalaciones y Traslados"). NO se persisten en `servicios`: las consume el
   * Control de Instalaciones en memoria.
   */
  instalaciones: ServicioNuevo[]
  /**
   * Cierres de la última semana (ventana deslizante sobre `fecha_cierre`).
   * Solo incluye órdenes de la categoría "Servicios Técnicos" con estado
   * cerrado y fecha dentro de los 7 días previos al cierre más reciente del
   * archivo. Es el conjunto que alimenta `servicios_cierres`.
   */
  cierresRecientes: CierreTecnico[]
  /**
   * Filas descartadas por jurisdicción: ciudades no registradas o de otro
   * distrito (anomalía: se muestra con ⚠️). NO incluye las excluidas.
   */
  ignoradas: number
  /** Filas de ciudades `excluidas` del distrito (p. ej. Villa Rica): línea neutra. */
  excluidas: ExclusionesConfig
}

/** Días de la ventana deslizante de cierres. */
export const DIAS_VENTANA_CIERRES = 7

/**
 * Fecha local en `YYYY-MM-DD` — la clave de día que usa toda la ventana.
 *
 * Se leen los componentes LOCALES porque `parsearFecha` construye las fechas a
 * medianoche local (`new Date(anio, mes-1, dia)`). Por eso una fecha del 3 de
 * noviembre NO se guarda como `2026-11-03T00:00:00Z`, sino como
 * `2026-11-03T05:00:00Z` (Bogotá = UTC−5). Leerla con `getUTC*` daría el 3,
 * pero cualquier fecha con hora real de la tarde (p. ej. `...T23:00:00Z`)
 * saltaría al día siguiente. Con `get*` local, el día que el usuario ve en
 * Sigma es exactamente el resultado.
 */
export function claveDia(fecha: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${fecha.getFullYear()}-${pad(fecha.getMonth() + 1)}-${pad(fecha.getDate())}`
}

/**
 * Recorta un lote de cierres a la ventana deslizante de `DIAS_VENTANA_CIERRES`.
 *
 * La referencia es la fecha de cierre MÁS RECIENTE del propio archivo, no la
 * de hoy: si Daniel sube un reporte de hace cinco días, la semana se cuenta
 * desde ese corte y no se pierde todo por "estar vencido".
 *
 * La comparación es por DÍA CALENDARIO, no por horas exactas: una orden
 * cerrada a las 10:00 del día límite cuenta como "hace 7 días" aunque el
 * cierre más reciente sea a las 15:30. Comparar por timestamp dejaba fuera
 * las primeras horas del séptimo día.
 *
 * Las órdenes sin fecha de cierre se descartan: sin fecha no hay ventana.
 */
export function filtrarVentanaCierres<T extends { fecha_cierre?: string }>(
  cerrados: T[],
): T[] {
  if (cerrados.length === 0) return []

  // Se trabaja con claves de día (`YYYY-MM-DD`) para evitar desfases de zona.
  const dias = cerrados
    .map((cierre) => (cierre.fecha_cierre ? claveDia(new Date(cierre.fecha_cierre)) : ''))
    .filter(Boolean)
    .sort()
  if (dias.length === 0) return []

  const diaMaximo = dias[dias.length - 1]!
  const [anio, mes, dia] = diaMaximo.split('-').map(Number)
  const desde = new Date(anio!, mes! - 1, dia!)
  desde.setDate(desde.getDate() - DIAS_VENTANA_CIERRES)
  const diaLimite = claveDia(desde)

  // Comparación lexicográfica de `YYYY-MM-DD` == comparación cronológica.
  return cerrados.filter((cierre) => {
    if (!cierre.fecha_cierre) return false
    const clave = claveDia(new Date(cierre.fecha_cierre))
    return clave >= diaLimite && clave <= diaMaximo
  })
}

/** Opciones de parseo; `tiposInstalaciones` desvía esas órdenes al módulo de instalaciones. */
export interface OpcionesParseoSigma {
  ciudadFiltro?: string
  /**
   * Distrito cuya jurisdicción se aplica (registro `src/config/distritos.ts`).
   * Por defecto `cali_sur`, el distrito operativo actual.
   */
  distrito?: DistritoId
  /**
   * Claves normalizadas (`limpiarTexto(tipo_servicio)`) de la categoría
   * "Instalaciones y Traslados". Si no se pasa, el ruteo queda inactivo.
   */
  tiposInstalaciones?: ReadonlySet<string>
  /**
   * Claves normalizadas de la categoría "Servicios Técnicos". Si se pasa, las
   * órdenes cerradas de esos tipos se recortan a la ventana de 7 días y se
   * devuelven en `cierresRecientes`. Si no se pasa, se aplica la ventana a
   * TODOS los cierres (fail-open: no se pierde ninguno por clasificación).
   */
  tiposCierres?: ReadonlySet<string>
}

/**
 * Lee un reporte Sigma y bifurca las órdenes en tres destinos:
 *
 *   - `instalaciones`: estado 'Nueva'/'Pendiente' y tipo de la categoría
 *     "Instalaciones y Traslados" (solo memoria, nunca se persisten).
 *   - `cerrados`: estado cerrado (solo auditoría).
 *   - `abiertos`: el resto, candidatas al despacho.
 *
 * Un estado vacío/desconocido se trata como abierto para no perder datos.
 */
export async function parseServiciosSigma(
  file: File,
  opciones: OpcionesParseoSigma | string = {},
): Promise<ParseoSigma> {
  // Retrocompatible: el segundo argumento era la ciudad como string.
  const { ciudadFiltro, tiposInstalaciones, tiposCierres, distrito } =
    typeof opciones === 'string' ? { ciudadFiltro: opciones } : opciones

  const { servicios, descartadas, excluidas } = await parseServiciosInterno(
    file,
    ciudadFiltro,
    distrito,
  )

  const abiertos: ServicioNuevo[] = []
  const cerrados: ServicioNuevo[] = []
  const instalaciones: ServicioNuevo[] = []

  for (const servicio of servicios) {
    if (clasificarEstadoSigma(servicio.estado_sigma) === 'cerrada') {
      cerrados.push(servicio)
      continue
    }

    // Ruteo a instalaciones ANTES del despacho: estas órdenes no deben
    // terminar ni en `servicios` ni en la matriz de asignación.
    const esInstalacion =
      tiposInstalaciones?.has(limpiarTexto(servicio.tipo_servicio)) === true &&
      estaNuevaOPendiente(servicio.estado_sigma)

    if (esInstalacion) {
      instalaciones.push(servicio)
    } else {
      abiertos.push(servicio)
    }
  }

  // ---- Ventana deslizante de cierres (última semana) ----
  // Solo "Servicios Técnicos" si se conoce la categoría; si no, todos los
  // cierres (fail-open: nunca se descarta una ejecución por falta de mapeo).
  const candidatos =
    tiposCierres && tiposCierres.size > 0
      ? cerrados.filter((s) => tiposCierres.has(limpiarTexto(s.tipo_servicio)))
      : cerrados

  const enVentana = filtrarVentanaCierres(candidatos)

  const cierresRecientes: CierreTecnico[] = enVentana.map((servicio) => ({
    ...servicio,
    fecha_cierre: claveDia(new Date(servicio.fecha_cierre ?? new Date())),
    tecnico_cierre: servicio.tecnico_sigma?.trim() || undefined,
  }))

  console.log(
    `[Parser] Órdenes leídas de tu zona: ${servicios.length} | Descartadas de otras zonas: ${descartadas} | Excluidas por configuración: ${excluidas.total} | Abiertas: ${abiertos.length} | Cerradas: ${cerrados.length} | Instalaciones: ${instalaciones.length} | Cierres última semana: ${cierresRecientes.length}`,
  )

  return { abiertos, cerrados, instalaciones, cierresRecientes, ignoradas: descartadas, excluidas }
}

/** Universo completo de un corte, confinado a un distrito. */
export interface CorteDistrito {
  /** Órdenes del distrito (abiertas + cerradas + instalaciones). */
  servicios: ServicioNuevo[]
  /** Filas de ciudades no registradas o de otro distrito (anomalía, ⚠️). */
  ignoradas: number
  /** Filas de ciudades `excluidas` del distrito (línea neutra). */
  excluidas: ExclusionesConfig
}

/**
 * Lee un reporte Sigma (.xlsx/.xls/.csv) y devuelve el universo completo del
 * distrito (abiertos + cerrados + instalaciones) para la auditoría de cierres,
 * junto con cuántas filas de otros distritos se ignoraron. La ventana de 7
 * días vive en `cierresRecientes` y NO recorta este resultado.
 */
export async function parseServiciosExcel(
  file: File,
  distrito: DistritoId,
): Promise<CorteDistrito> {
  const { abiertos, cerrados, instalaciones, ignoradas, excluidas } = await parseServiciosSigma(
    file,
    { distrito },
  )
  return { servicios: [...abiertos, ...cerrados, ...instalaciones], ignoradas, excluidas }
}

// ---- Parseo de la matriz de asignación (importación masiva) ----

// Campos de la matriz de asignación.
type CampoMatriz = 'sucursal' | 'barrio' | 'tecnico' | 'tipo_servicio'

const CAMPOS_MATRIZ_REQUERIDOS: readonly CampoMatriz[] = ['sucursal', 'barrio', 'tecnico']

/** Mapea un encabezado normalizado de la matriz a su campo. */
function mapearColumnaMatriz(clave: string): CampoMatriz | null {
  if (clave === 'sucursal' || clave === 'ciudad' || clave === 'municipio') return 'sucursal'
  if (clave === 'barrio' || clave === 'sector') return 'barrio'
  if (clave === 'tecnico') return 'tecnico'
  if (
    clave === 'tiposervicio' ||
    clave === 'tipodeservicio' ||
    clave === 'tiposolicitud' ||
    clave === 'servicio' ||
    clave === 'item'
  ) {
    return 'tipo_servicio'
  }
  return null
}

/** Selecciona la hoja con la matriz: prefiere nombres alusivos, si no la primera con datos. */
function seleccionarHojaMatriz(workbook: XLSX.WorkBook): XLSX.WorkSheet | null {
  const nombres = workbook.SheetNames
  if (nombres.length === 0) return null

  const preferida = nombres.find((nombre) => {
    const n = nombre.toLowerCase()
    return (
      n.includes('matriz') ||
      n.includes('regla') ||
      n.includes('asignacion') ||
      n.includes('tecnico')
    )
  })
  if (preferida) {
    const hoja = workbook.Sheets[preferida]
    if (hoja) return hoja
  }

  for (const nombre of nombres) {
    const hoja = workbook.Sheets[nombre]
    if (hoja && XLSX.utils.sheet_to_json<unknown[]>(hoja, { header: 1 }).length > 1) {
      return hoja
    }
  }

  return workbook.Sheets[nombres[0]] ?? null
}

/**
 * Lee un Excel con la matriz de asignación.
 * Columnas esperadas: [sucursal, barrio, TECNICO] y, opcionalmente, tipo_servicio/servicio.
 */
export async function parsearMatrizExcel(file: File): Promise<FilaMatrizImport[]> {
  const buffer = await file.arrayBuffer()
  const workbook = XLSX.read(buffer, { type: 'array' })

  const hoja = seleccionarHojaMatriz(workbook)
  if (!hoja) return []

  const filas = XLSX.utils.sheet_to_json<unknown[]>(hoja, {
    header: 1,
    defval: '',
    raw: true,
    blankrows: false,
  })

  if (filas.length === 0) return []

  const encabezados = filas[0] ?? []

  const indicePorCampo = new Map<CampoMatriz, number>()
  encabezados.forEach((celda, idx) => {
    if (typeof celda !== 'string') return
    const campo = mapearColumnaMatriz(normalizarClave(celda))
    if (campo && !indicePorCampo.has(campo)) indicePorCampo.set(campo, idx)
  })

  const faltantes = CAMPOS_MATRIZ_REQUERIDOS.filter((campo) => !indicePorCampo.has(campo))
  if (faltantes.length > 0) {
    throw new Error(`Faltan columnas requeridas en la matriz: ${faltantes.join(', ')}`)
  }

  const filasMatriz: FilaMatrizImport[] = []

  for (let i = 1; i < filas.length; i++) {
    const fila = filas[i] ?? []

    const sucursal = obtenerTexto(fila, indicePorCampo.get('sucursal'))
    const barrio = obtenerTexto(fila, indicePorCampo.get('barrio'))
    const tecnico = obtenerTexto(fila, indicePorCampo.get('tecnico'))
    const tipoServicio = obtenerTexto(fila, indicePorCampo.get('tipo_servicio'))

    // Ignorar filas vacías o sin técnico.
    if (!sucursal && !barrio && !tecnico) continue
    if (!tecnico) continue

    filasMatriz.push({
      sucursal,
      barrio,
      tecnico,
      tipo_servicio: tipoServicio || undefined,
    })
  }

  return filasMatriz
}
