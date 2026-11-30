import type { DistritoId } from './distritos'

/**
 * Distritos con módulos y carga de datos habilitados — PUNTO ÚNICO DE CONTROL.
 *
 * Desde la Fase 4 la línea base, los silos, las lecturas y las vistas están
 * confinados por distrito, así que el Eje Cafetero queda habilitado. Un
 * distrito fuera de este conjunto ve "Distrito en preparación" (con la
 * previsualización sin escrituras).
 *
 * Para volver a bloquear un distrito basta con quitarlo de este conjunto.
 */
const DISTRITOS_CON_DATOS: ReadonlySet<DistritoId> = new Set<DistritoId>(['cali_sur', 'eje'])

/** ¿El distrito tiene habilitados los módulos y la carga de datos? */
export function distritoConDatosHabilitados(id: DistritoId): boolean {
  return DISTRITOS_CON_DATOS.has(id)
}
