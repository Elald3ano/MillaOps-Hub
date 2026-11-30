import type { DistritoId } from '../../config/distritos'
import type { CierreTecnico, ServicioNuevo } from '../../types'

/**
 * Contrato de la ENTRADA DE DATOS del Hub.
 *
 * Hoy la única fuente es el archivo Sigma (.xlsx/.csv). Una conexión directa a
 * las bases principales será otra implementación de `FuenteIntake`: el
 * orquestador (`ejecutarIntake`) y los módulos de la UI no cambian.
 */

/** Lo que el orquestador necesita saber para pedir los datos a la fuente. */
export interface ContextoIntake {
  /** Distrito activo: la fuente solo devuelve órdenes de sus ciudades. */
  distrito: DistritoId
  /** Claves `limpiarTexto(tipo)` de "Instalaciones y Traslados". */
  tiposInstalaciones: ReadonlySet<string>
  /** Claves `limpiarTexto(tipo)` de "Servicios Técnicos" (ventana de cierres). */
  tiposCierres: ReadonlySet<string>
  /** Filtro opcional por ciudad dentro del distrito. */
  ciudadFiltro?: string
}

/** Datos ya normalizados y confinados al distrito, listos para el intake. */
export interface LoteIntake {
  abiertos: ServicioNuevo[]
  cerrados: ServicioNuevo[]
  instalaciones: ServicioNuevo[]
  cierresRecientes: CierreTecnico[]
  /** Filas descartadas por pertenecer a ciudades de otro distrito o ajenas. */
  ignoradas: number
}

export interface FuenteIntake {
  /** Nombre legible del origen (p. ej. el nombre del archivo). */
  descripcion: string
  leer(contexto: ContextoIntake): Promise<LoteIntake>
}
