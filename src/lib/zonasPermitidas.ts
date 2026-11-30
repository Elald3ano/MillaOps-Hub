import { canonicaEnDistrito, esCiudadDeDistrito, sucursalesDe } from '../config/distritos'
import type { DistritoId } from '../config/distritos'

/**
 * Jurisdicción operativa de la app. Las sucursales y alias viven en el
 * registro central `src/config/distritos.ts`; este módulo conserva su API
 * pública histórica, fijada al distrito operativo actual.
 */
const DISTRITO_OPERATIVO: DistritoId = 'cali_sur'

/** Sucursales autorizadas (jurisdicción operativa), en forma canónica. */
export const SUCURSALES_AUTORIZADAS: readonly string[] = sucursalesDe(DISTRITO_OPERATIVO)

/**
 * ¿La ciudad pertenece a la jurisdicción operativa?
 * Acepta alias y prefijo de operación ("Legon · Tulua").
 * Devuelve `false` para ciudades fuera de la lista blanca.
 */
export function esSucursalAutorizada(ciudad: string | null | undefined): boolean {
  return esCiudadDeDistrito(ciudad, DISTRITO_OPERATIVO)
}

/**
 * Devuelve el nombre canónico de una ciudad (la forma exacta de la lista
 * blanca), resolviendo alias y unificando variantes por mayúsculas/tildes.
 * Devuelve `''` si la ciudad no pertenece a la jurisdicción operativa.
 */
export function ciudadCanonica(ciudad: string | null | undefined): string {
  return canonicaEnDistrito(ciudad, DISTRITO_OPERATIVO)
}
