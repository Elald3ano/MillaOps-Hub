import type { DistritoId } from './distritos'

/**
 * ⚠️ BLOQUEO TEMPORAL HASTA LAS FASES 3 Y 4 — PUNTO ÚNICO DE RETIRO.
 *
 * `reemplazarServiciosActivos` todavía borra TODOS los lotes sin filtrar por
 * distrito, y las lecturas siguen siendo de Cali Sur. Mientras eso no cambie,
 * solo los distritos de este conjunto muestran módulos y datos; el resto ve
 * "Distrito en preparación" (ni datos de Cali ni carga de informes).
 *
 * Para retirar el bloqueo: hacer que `distritoConDatosHabilitados` devuelva
 * siempre `true` (o eliminar este archivo y su único uso en `App.tsx`).
 */
const DISTRITOS_CON_DATOS: ReadonlySet<DistritoId> = new Set<DistritoId>(['cali_sur'])

/** ¿El distrito tiene habilitados los módulos y la carga de datos? */
export function distritoConDatosHabilitados(id: DistritoId): boolean {
  return DISTRITOS_CON_DATOS.has(id)
}
