import { createContext } from 'react'
import { DISTRITOS } from '../config/distritos'
import type { DistritoConfig, DistritoId } from '../config/distritos'

/** Distrito activo al abrir la app por primera vez o si el guardado no es válido. */
export const DISTRITO_POR_DEFECTO: DistritoId = 'cali_sur'

/** Clave de `localStorage` donde se recuerda el distrito elegido. */
export const CLAVE_DISTRITO_STORAGE = 'millaops.distritoActivo'

export interface DistritoContextValue {
  distritoId: DistritoId
  /** Configuración completa del distrito activo (registro central). */
  distrito: DistritoConfig
  setDistrito: (id: DistritoId) => void
  /** Todos los distritos del registro, en su orden de declaración. */
  distritos: readonly DistritoConfig[]
}

/** ¿El valor corresponde a un distrito del registro? */
export function esDistritoId(valor: unknown): valor is DistritoId {
  return typeof valor === 'string' && DISTRITOS.some((d) => d.id === valor)
}

export const DistritoContext = createContext<DistritoContextValue | null>(null)
