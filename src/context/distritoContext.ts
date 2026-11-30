import { createContext } from 'react'
import type { DistritoConfig, DistritoId } from '../config/distritos'

// La validación vive en el registro (sin dependencia de React) para que la capa
// de servicios la use; se re-exporta aquí por compatibilidad.
export { esDistritoId } from '../config/distritos'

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

export const DistritoContext = createContext<DistritoContextValue | null>(null)
