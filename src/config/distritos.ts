import { limpiarBarrio, limpiarPrefijoOperacion, limpiarTexto } from '../lib/normalizer'

/**
 * Registro central de distritos (fuente única de jurisdicción).
 *
 * Cada distrito declara sus sucursales canónicas (sin tildes, misma forma que
 * devuelven `canonicaGlobal` y `canonicaEnDistrito`), los alias con que Sigma las escribe y las
 * ciudades excluidas de forma explícita. Para agregar un distrito basta con
 * añadirlo aquí: la base de datos guarda `distrito` como TEXT sin CHECK.
 *
 * Toda comparación usa `limpiarTexto(limpiarPrefijoOperacion(...))`, así que
 * "Legon · Tulua", "TULUÁ" y "tulua" resuelven a la misma clave.
 */

export type DistritoId = 'cali_sur' | 'eje'

export interface DistritoConfig {
  id: DistritoId
  nombre: string
  /** Nombres canónicos de las sucursales autorizadas del distrito. */
  sucursales: readonly string[]
  /** Variante escrita por Sigma → nombre canónico (debe estar en `sucursales`). */
  aliases: Readonly<Record<string, string>>
  /** Ciudades que aparecen en los reportes pero NO pertenecen al distrito. */
  excluidas: readonly string[]
  /** Color de identificación en la UI (hex). */
  color: string
}

export const DISTRITOS: readonly DistritoConfig[] = [
  {
    id: 'cali_sur',
    nombre: 'Cali Sur',
    sucursales: [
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
      'Los Mangos',
      'La Union Valle',
      'La Paila',
      'Bugalagrande',
      'Buga',
      'BuenaVentura',
      'Andalucia',
    ],
    aliases: {
      Toro: 'Toro Valle',
      Presidente: 'Presidente Valle',
      // Los Mangos es sucursal propia (antes alias de Cali). No hay alias
      // 'Los Mangos': tendría la misma clave que la sucursal y la validación
      // de arranque lo rechazaría como duplicado.
      'Los Mangos - Cali': 'Los Mangos',
      // `limpiarTexto` normaliza tildes: "La Unión", "La Unión Valle" y
      // "Unión Valle" caen en las mismas claves.
      'La Union': 'La Union Valle',
      Union: 'La Union Valle',
      'Union Valle': 'La Union Valle',
      'La Paila Valle': 'La Paila',
      // Subzonas del reporte unificado multioperación (Sigma, nov-2026).
      'El Placer - Cerrito': 'Cerrito',
      'Cerrito 2-CableProyectos': 'Cerrito',
      'LomaLinda - Cali': 'Cali',
    },
    excluidas: ['Villa Rica'],
    color: '#0ea5e9',
  },
  {
    id: 'eje',
    nombre: 'Eje',
    sucursales: [
      'Pereira',
      'Armenia',
      'Santa Rosa de Cabal',
      'Chinchina',
      'Manizales',
      'La Virginia',
      'Calarca',
      'Montenegro',
      'Villamaria',
      'Salamina',
      'La Tebaida',
      'Viterbo',
      'Riosucio',
      'Barcelona',
      'Circasia',
      'Dosquebradas',
      'Supia',
      'Palestina',
      'Risaralda',
      'Neira',
      'Concordia',
      'Anserma',
      'Quinchia',
      'Apia',
      'Istmina',
      'Aranzazu',
      'Aguadas',
      'Belen de Umbria',
      'Santuario',
    ],
    aliases: {
      'Quinchia - Rsrlda': 'Quinchia',
    },
    excluidas: [],
    color: '#f59e0b',
  },
]

/** Clave normalizada de una sucursal: sin prefijo de operación ni tildes. */
function claveCiudad(ciudad: string): string {
  return limpiarTexto(limpiarPrefijoOperacion(ciudad))
}

interface EntradaIndice {
  distrito: DistritoId
  canonica: string
}

/**
 * Construye el índice clave → (distrito, canónica) y valida el registro.
 * Se ejecuta al cargar el módulo: un registro inconsistente rompe el arranque
 * con un error explícito en vez de asignar órdenes al distrito equivocado.
 */
function construirIndice(distritos: readonly DistritoConfig[]): Map<string, EntradaIndice> {
  const indice = new Map<string, EntradaIndice>()
  const ids = new Set<string>()

  const registrar = (clave: string, entrada: EntradaIndice, origen: string) => {
    if (!clave) {
      throw new Error(`[distritos] ${origen} produce una clave vacía en "${entrada.distrito}".`)
    }
    const previa = indice.get(clave)
    if (previa) {
      throw new Error(
        `[distritos] La ciudad ${origen} aparece en dos distritos o dos veces: ` +
          `"${previa.distrito}" (${previa.canonica}) y "${entrada.distrito}" (${entrada.canonica}). ` +
          'Cada ciudad y cada alias deben pertenecer a un único distrito.',
      )
    }
    indice.set(clave, entrada)
  }

  for (const distrito of distritos) {
    if (ids.has(distrito.id)) {
      throw new Error(`[distritos] Distrito duplicado: "${distrito.id}".`)
    }
    ids.add(distrito.id)

    const propias = new Map<string, string>()
    for (const sucursal of distrito.sucursales) {
      const clave = claveCiudad(sucursal)
      registrar(clave, { distrito: distrito.id, canonica: sucursal }, `"${sucursal}"`)
      propias.set(clave, sucursal)
    }

    for (const [alias, destino] of Object.entries(distrito.aliases)) {
      const canonica = propias.get(claveCiudad(destino))
      if (!canonica) {
        throw new Error(
          `[distritos] El alias "${alias}" de "${distrito.id}" apunta a "${destino}", ` +
            'que no es una sucursal de ese distrito.',
        )
      }
      registrar(claveCiudad(alias), { distrito: distrito.id, canonica }, `"${alias}" (alias)`)
    }

    for (const excluida of distrito.excluidas) {
      if (propias.has(claveCiudad(excluida))) {
        throw new Error(
          `[distritos] "${excluida}" figura a la vez como sucursal y como excluida en "${distrito.id}".`,
        )
      }
    }
  }

  return indice
}

const INDICE_CIUDADES = construirIndice(DISTRITOS)
const DISTRITOS_POR_ID = new Map(DISTRITOS.map((d) => [d.id, d]))

/** ¿El valor corresponde a un distrito del registro? */
export function esDistritoId(valor: unknown): valor is DistritoId {
  return typeof valor === 'string' && DISTRITOS.some((d) => d.id === valor)
}

/** Configuración de un distrito por id. */
export function getDistrito(id: DistritoId): DistritoConfig {
  const distrito = DISTRITOS_POR_ID.get(id)
  if (!distrito) throw new Error(`[distritos] Distrito desconocido: "${id}".`)
  return distrito
}

/** Distrito al que pertenece una ciudad (acepta alias y prefijo de operación), o `null`. */
export function distritoDeCiudad(ciudad: string | null | undefined): DistritoConfig | null {
  if (!ciudad) return null
  const entrada = INDICE_CIUDADES.get(claveCiudad(ciudad))
  return entrada ? getDistrito(entrada.distrito) : null
}

/** Sucursales canónicas de un distrito. */
export function sucursalesDe(distritoId: DistritoId): readonly string[] {
  return getDistrito(distritoId).sucursales
}

/** ¿La ciudad pertenece al distrito indicado? */
export function esCiudadDeDistrito(
  ciudad: string | null | undefined,
  distritoId: DistritoId,
): boolean {
  if (!ciudad) return false
  return INDICE_CIUDADES.get(claveCiudad(ciudad))?.distrito === distritoId
}

/**
 * Nombre canónico de la ciudad en cualquier distrito del registro (resuelve
 * alias y prefijo de operación). Devuelve `''` si la ciudad no está registrada
 * o está excluida (p. ej. "Villa Rica"). Úsala antes de escribir reglas,
 * ciudades activas o catálogo: "Toro" se persiste como "Toro Valle".
 */
export function canonicaGlobal(ciudad: string | null | undefined): string {
  if (!ciudad) return ''
  return INDICE_CIUDADES.get(claveCiudad(ciudad))?.canonica ?? ''
}

/**
 * Si la ciudad figura en `excluidas` del distrito (p. ej. "Villa Rica" en
 * cali_sur), devuelve su nombre configurado; si no, `''`. Sirve para separar
 * las exclusiones por configuración de las filas realmente ajenas.
 */
export function ciudadExcluidaEn(
  ciudad: string | null | undefined,
  distritoId: DistritoId,
): string {
  if (!ciudad) return ''
  const clave = claveCiudad(ciudad)
  return getDistrito(distritoId).excluidas.find((e) => claveCiudad(e) === clave) ?? ''
}

/**
 * Clave canónica de ciudad dentro del distrito: `limpiarTexto(canónica)`.
 * Si la ciudad no pertenece al distrito, cae a `limpiarTexto(ciudad)` para no
 * fusionar ciudades ajenas con una del distrito.
 */
export function claveCiudadEnDistrito(
  ciudad: string | null | undefined,
  distritoId: DistritoId,
): string {
  return limpiarTexto(canonicaEnDistrito(ciudad, distritoId) || ciudad)
}

/**
 * Clave territorial canónica `${limpiarTexto(canónica)}|${limpiarBarrio(barrio)}`:
 * "Toro|JAMD-01 Centro" y "Toro Valle|Centro" son el mismo barrio.
 */
export function claveBarrioEnDistrito(
  ciudad: string | null | undefined,
  barrio: string | null | undefined,
  distritoId: DistritoId,
): string {
  return `${claveCiudadEnDistrito(ciudad, distritoId)}|${limpiarBarrio(barrio)}`
}

/**
 * Nombre canónico de la ciudad dentro del distrito indicado (resuelve alias y
 * prefijo de operación). Devuelve `''` si la ciudad no pertenece al distrito.
 */
export function canonicaEnDistrito(
  ciudad: string | null | undefined,
  distritoId: DistritoId,
): string {
  if (!ciudad) return ''
  const entrada = INDICE_CIUDADES.get(claveCiudad(ciudad))
  return entrada?.distrito === distritoId ? entrada.canonica : ''
}
