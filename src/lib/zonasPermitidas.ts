import { limpiarPrefijoOperacion, limpiarTexto } from './normalizer'

// Lista de sucursales autorizadas (jurisdicción operativa).
export const SUCURSALES_AUTORIZADAS = [
  'Zarzal',
  'Yumbo',
  'Villa Gorgona',
  'Tulua',
  'Toro Valle',
  'Todos los Santos',
  'Sonso',
  'Santander de Quilichao',
  'Roldanillo',
  'Puerto Tejada',
  'Presidente Valle',
  'Palmira',
  'Miranda',
  'Jamundi',
  'Poblado Valle',
  'Guacari',
  'Florida',
  'Chancos',
  'Cerrito',
  'Carmelo',
  'Candelaria',
  'Caloto',
  'Cali',
  'La Union Valle',
  'La Paila',
  'Bugalagrande',
  'Buga',
  'BuenaVentura',
  'Andalucia',
] as const

// Set normalizado para búsqueda O(1).
const SUCURSALES_SET = new Set(SUCURSALES_AUTORIZADAS.map((s) => limpiarTexto(s)))

// Alias específicos de nombres de sistemas (Sigma).
const ALIASES: Record<string, string> = {
  [limpiarTexto('Toro')]: limpiarTexto('Toro Valle'),
  [limpiarTexto('Presidente')]: limpiarTexto('Presidente Valle'),
  [limpiarTexto('Los Mangos - Cali')]: limpiarTexto('Cali'),
  [limpiarTexto('Los Mangos')]: limpiarTexto('Cali'),
  // La Union → canónico "La Union Valle". `limpiarTexto` normaliza tildes,
  // por lo que "La Unión", "La Unión Valle" y "Unión Valle" caen en las
  // mismas claves (no se duplican).
  [limpiarTexto('La Union')]: limpiarTexto('La Union Valle'),
  [limpiarTexto('Union')]: limpiarTexto('La Union Valle'),
  [limpiarTexto('Union Valle')]: limpiarTexto('La Union Valle'),
  [limpiarTexto('La Paila Valle')]: limpiarTexto('La Paila'),
  // Subzonas del reporte unificado multioperación (Sigma, nov-2026).
  [limpiarTexto('El Placer - Cerrito')]: limpiarTexto('Cerrito'),
  [limpiarTexto('Cerrito 2-CableProyectos')]: limpiarTexto('Cerrito'),
  [limpiarTexto('LomaLinda - Cali')]: limpiarTexto('Cali'),
}

/** Clave normalizada de una sucursal: sin prefijo de operación ("Legon · "). */
function claveSucursal(ciudad: string): string {
  return limpiarTexto(limpiarPrefijoOperacion(ciudad))
}

/**
 * ¿La ciudad pertenece a la jurisdicción operativa?
 * Devuelve `false` para ciudades fuera de la lista blanca.
 */
export function esSucursalAutorizada(ciudad: string | null | undefined): boolean {
  if (!ciudad) return false
  const limpio = claveSucursal(ciudad)
  return SUCURSALES_SET.has(limpio) || SUCURSALES_SET.has(ALIASES[limpio] || '')
}

// Mapa normalizado → nombre canónico (incluye alias), para unificar variantes
// por mayúsculas/minúsculas, tildes o alias de sistema.
const CANONICAS_POR_LIMPIO = new Map<string, string>()
for (const s of SUCURSALES_AUTORIZADAS) {
  CANONICAS_POR_LIMPIO.set(limpiarTexto(s), s)
}
for (const [aliasKey, aliasTarget] of Object.entries(ALIASES)) {
  const canonica = CANONICAS_POR_LIMPIO.get(aliasTarget)
  if (canonica && !CANONICAS_POR_LIMPIO.has(aliasKey)) {
    CANONICAS_POR_LIMPIO.set(aliasKey, canonica)
  }
}

/**
 * Devuelve el nombre canónico de una ciudad (la forma exacta de la lista
 * blanca), resolviendo alias y unificando variantes por mayúsculas/tildes.
 * Devuelve `''` si la ciudad no pertenece a la jurisdicción operativa.
 */
export function ciudadCanonica(ciudad: string | null | undefined): string {
  if (!ciudad) return ''
  return CANONICAS_POR_LIMPIO.get(claveSucursal(ciudad)) ?? ''
}
