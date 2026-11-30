import { getDistrito } from '../../config/distritos'
import type { DistritoId } from '../../config/distritos'
import { limpiarTexto } from '../../lib/normalizer'
import { aplicarMatrizAsignacion } from '../assignmentEngine'
import {
  reemplazarCierresRecientes,
  reemplazarInstalacionesActivas,
  reemplazarServiciosActivos,
} from '../supabaseService'
import type { ResultadoReemplazoDespacho, ResultadoReemplazoSilo } from '../supabaseService'
import type { CierreTecnico, ReglaAsignacion, ServicioNuevo } from '../../types'
import type { ExclusionesConfig, FuenteIntake, LoteIntake } from './fuente'

/** Persistencia que usa el intake (inyectable para pruebas o un backend futuro). */
export interface PersistenciaIntake {
  reemplazarServiciosActivos: (
    distrito: DistritoId,
    nombre: string,
    servicios: ServicioNuevo[],
  ) => Promise<ResultadoReemplazoDespacho>
  reemplazarInstalacionesActivas: (
    distrito: DistritoId,
    instalaciones: ServicioNuevo[],
  ) => Promise<ResultadoReemplazoSilo>
  reemplazarCierresRecientes: (
    distrito: DistritoId,
    cierres: CierreTecnico[],
  ) => Promise<ResultadoReemplazoSilo>
}

const PERSISTENCIA_SUPABASE: PersistenciaIntake = {
  reemplazarServiciosActivos,
  reemplazarInstalacionesActivas,
  reemplazarCierresRecientes,
}

/** Entradas del paso compartido (lectura + categorías + matriz), sin persistencia. */
export interface OpcionesPreparacionIntake {
  fuente: FuenteIntake
  distrito: DistritoId
  /** Claves de tipos mapeados a categorías con `activo_despacho = false`. */
  tiposNoDespachables: ReadonlySet<string>
  tiposInstalaciones: ReadonlySet<string>
  tiposCierres: ReadonlySet<string>
  reglas: ReglaAsignacion[]
  ciudadFiltro?: string
}

export interface OpcionesIntake extends OpcionesPreparacionIntake {
  /** Nombre del lote de carga (p. ej. "<archivo> — 30 nov 2026 10:05"). */
  nombreLote: string
  persistencia?: PersistenciaIntake
}

/** Resultado del paso compartido: lo leído y lo que iría al despacho. */
interface IntakePreparado {
  lote: LoteIntake
  /** Órdenes del distrito aceptadas (abiertas + cerradas + instalaciones). */
  cargadas: number
  /** Abiertas despachables (fail-open), ya asignadas con la matriz. */
  asignados: ServicioNuevo[]
  omitidasPorCategoria: number
}

/**
 * Paso compartido del intake (sin efectos en la base):
 * fuente → filtro de categorías (fail-open: lo no mapeado entra) → matriz.
 * Si la fuente no trae nada del distrito, no ejecuta la matriz.
 */
async function prepararIntake(opciones: OpcionesPreparacionIntake): Promise<IntakePreparado> {
  const { fuente, distrito, tiposNoDespachables, tiposInstalaciones, tiposCierres, reglas, ciudadFiltro } =
    opciones

  const lote = await fuente.leer({ distrito, tiposInstalaciones, tiposCierres, ciudadFiltro })
  const cargadas = lote.abiertos.length + lote.cerrados.length + lote.instalaciones.length
  if (cargadas === 0) return { lote, cargadas, asignados: [], omitidasPorCategoria: 0 }

  const despachables = lote.abiertos.filter(
    (servicio) => !tiposNoDespachables.has(limpiarTexto(servicio.tipo_servicio)),
  )
  return {
    lote,
    cargadas,
    asignados: aplicarMatrizAsignacion(despachables, reglas),
    omitidasPorCategoria: lote.abiertos.length - despachables.length,
  }
}

/**
 * Qué pasó con el despacho:
 * - `reemplazado`: nueva línea base activa.
 * - `vacio`: el origen no trae nada del distrito → no se tocó NADA.
 * - `sin_abiertas`: solo cerradas/instalaciones → el despacho vigente se conserva.
 * - `todo_excluido`: todas las abiertas son de categorías excluidas → se conserva.
 * - `error`: falló la carga del despacho → la línea base vigente se conserva.
 */
export type EstadoDespachoIntake = 'reemplazado' | 'vacio' | 'sin_abiertas' | 'todo_excluido' | 'error'

export interface ResumenIntake {
  distrito: DistritoId
  nombreDistrito: string
  /** Órdenes del distrito aceptadas (abiertas + cerradas + instalaciones). */
  cargadas: number
  /** Filas de ciudades no registradas o de otro distrito (anomalía, ⚠️). */
  ignoradas: number
  /** Filas de ciudades `excluidas` del distrito (p. ej. Villa Rica): línea neutra. */
  excluidas: ExclusionesConfig
  abiertas: number
  /** Abiertas omitidas por categoría (fail-open: los tipos sin mapeo entran). */
  omitidasPorCategoria: number
  despacho: EstadoDespachoIntake
  despachadas: number
  asignadas: number
  cerrados: ServicioNuevo[]
  instalaciones: ServicioNuevo[]
  cierresRecientes: CierreTecnico[]
  /** Mensaje del fallo del despacho (si `despacho === 'error'`). */
  errorDespacho?: string
  /** Fallos no bloqueantes de los silos (instalaciones / cierres). */
  avisos: string[]
}

function mensajeDeError(motivo: unknown): string {
  return motivo instanceof Error ? motivo.message : String(motivo)
}

/**
 * Orquestador del intake (sin React): fuente → categorías (fail-open) →
 * matriz de asignación → persistencia confinada al distrito.
 *
 * Garantías:
 * - Si la fuente no trae nada del distrito, no se escribe nada.
 * - Despacho, instalaciones y cierres se persisten de forma independiente: un
 *   fallo en uno no impide los otros, y cada uno conserva lo vigente si falla.
 * - Las protecciones de "vacío" y "filas de otro distrito" viven además en la
 *   capa de servicio, así que protegen a cualquier llamador.
 */
export async function ejecutarIntake(opciones: OpcionesIntake): Promise<ResumenIntake> {
  const { distrito, nombreLote, persistencia = PERSISTENCIA_SUPABASE } = opciones

  const { lote, cargadas, asignados, omitidasPorCategoria } = await prepararIntake(opciones)

  const resumen: ResumenIntake = {
    distrito,
    nombreDistrito: getDistrito(distrito).nombre,
    cargadas,
    ignoradas: lote.ignoradas,
    excluidas: lote.excluidas,
    abiertas: lote.abiertos.length,
    omitidasPorCategoria: 0,
    despacho: 'vacio',
    despachadas: 0,
    asignadas: 0,
    cerrados: lote.cerrados,
    instalaciones: lote.instalaciones,
    cierresRecientes: lote.cierresRecientes,
    avisos: [],
  }

  // Nada del distrito activo (p. ej. un informe de otro distrito): no se toca nada.
  if (cargadas === 0) return resumen

  // Despacho: solo abiertas despachables (fail-open: lo no mapeado entra).
  resumen.omitidasPorCategoria = omitidasPorCategoria

  let tareaDespacho: Promise<ResultadoReemplazoDespacho | null>
  if (lote.abiertos.length === 0) {
    resumen.despacho = 'sin_abiertas'
    tareaDespacho = Promise.resolve(null)
  } else if (asignados.length === 0) {
    resumen.despacho = 'todo_excluido'
    tareaDespacho = Promise.resolve(null)
  } else {
    tareaDespacho = persistencia.reemplazarServiciosActivos(distrito, nombreLote, asignados)
  }

  const [rInstalaciones, rCierres, rDespacho] = await Promise.allSettled([
    persistencia.reemplazarInstalacionesActivas(distrito, lote.instalaciones),
    persistencia.reemplazarCierresRecientes(distrito, lote.cierresRecientes),
    tareaDespacho,
  ])

  // Los mensajes del servicio ya dicen qué quedó guardado y qué se conserva.
  if (rInstalaciones.status === 'rejected') {
    resumen.avisos.push(`Instalaciones: ${mensajeDeError(rInstalaciones.reason)}`)
  }
  if (rCierres.status === 'rejected') {
    resumen.avisos.push(`Cierres: ${mensajeDeError(rCierres.reason)}`)
  }

  if (rDespacho.status === 'rejected') {
    resumen.despacho = 'error'
    resumen.errorDespacho = mensajeDeError(rDespacho.reason)
  } else if (rDespacho.value && !rDespacho.value.omitido) {
    resumen.despacho = 'reemplazado'
    resumen.despachadas = asignados.length
    resumen.asignadas = asignados.filter((s) => s.tecnico_id !== null).length
  }

  return resumen
}

/**
 * Línea de resumen para el usuario: "✅ N cargadas para X · ⚠️ M ignoradas de
 * otras ciudades". El ⚠️ es solo para ciudades no registradas o de otro
 * distrito; las excluidas por configuración van en `lineaExcluidas` (neutra).
 */
export function lineaResumenIntake(resumen: ResumenIntake): string {
  const base = `✅ ${resumen.cargadas} cargadas para ${resumen.nombreDistrito}`
  return resumen.ignoradas > 0
    ? `${base} · ⚠️ ${resumen.ignoradas} ignoradas de otras ciudades`
    : base
}

// ---- Previsualización (sin escrituras) ----

/** Conteo de la previsualización por ciudad canónica. */
export interface PrevisualizacionCiudad {
  ciudad: string
  /** Abiertas despachables (tras el filtro de categorías, fail-open). */
  abiertas: number
  asignadas: number
  sinAsignar: number
}

export interface PrevisualizacionIntake {
  distrito: DistritoId
  nombreDistrito: string
  cargadas: number
  ignoradas: number
  excluidas: ExclusionesConfig
  /** Abiertas del distrito antes del filtro de categorías. */
  abiertas: number
  omitidasPorCategoria: number
  /** Por ciudad, de mayor a menor número de abiertas. */
  porCiudad: PrevisualizacionCiudad[]
  /** Tipos despachables sin categoría ("Sin Clasificar"), con su número de órdenes. */
  sinClasificar: Array<{ tipo: string; ordenes: number }>
}

export interface OpcionesPrevisualizacion extends OpcionesPreparacionIntake {
  /** Claves `limpiarTexto(tipo_solicitud)` mapeadas a alguna categoría. */
  tiposClasificados: ReadonlySet<string>
}

/**
 * Previsualiza un intake SIN ESCRIBIR NADA: no recibe persistencia, así que no
 * puede tocar la base. Reutiliza el paso compartido de `ejecutarIntake` y
 * devuelve, por ciudad, cuántas abiertas irían al despacho y cuántas quedarían
 * sin asignar con las reglas actuales del distrito.
 */
export async function previsualizarIntake(
  opciones: OpcionesPrevisualizacion,
): Promise<PrevisualizacionIntake> {
  const { lote, cargadas, asignados, omitidasPorCategoria } = await prepararIntake(opciones)

  const porCiudad = new Map<string, PrevisualizacionCiudad>()
  const sinClasificar = new Map<string, { tipo: string; ordenes: number }>()
  for (const servicio of asignados) {
    const fila = porCiudad.get(servicio.ciudad) ?? {
      ciudad: servicio.ciudad,
      abiertas: 0,
      asignadas: 0,
      sinAsignar: 0,
    }
    fila.abiertas++
    if (servicio.tecnico_id) fila.asignadas++
    else fila.sinAsignar++
    porCiudad.set(servicio.ciudad, fila)

    const clave = limpiarTexto(servicio.tipo_servicio)
    if (clave && !opciones.tiposClasificados.has(clave)) {
      const tipo = sinClasificar.get(clave) ?? { tipo: servicio.tipo_servicio, ordenes: 0 }
      tipo.ordenes++
      sinClasificar.set(clave, tipo)
    }
  }

  return {
    distrito: opciones.distrito,
    nombreDistrito: getDistrito(opciones.distrito).nombre,
    cargadas,
    ignoradas: lote.ignoradas,
    excluidas: lote.excluidas,
    abiertas: lote.abiertos.length,
    omitidasPorCategoria,
    porCiudad: [...porCiudad.values()].sort(
      (a, b) => b.abiertas - a.abiertas || a.ciudad.localeCompare(b.ciudad),
    ),
    sinClasificar: [...sinClasificar.values()].sort(
      (a, b) => b.ordenes - a.ordenes || a.tipo.localeCompare(b.tipo),
    ),
  }
}
