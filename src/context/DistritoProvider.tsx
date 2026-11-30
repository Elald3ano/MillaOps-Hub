import { useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { DISTRITOS, getDistrito } from '../config/distritos'
import type { DistritoId } from '../config/distritos'
import {
  CLAVE_DISTRITO_STORAGE,
  DISTRITO_POR_DEFECTO,
  DistritoContext,
  esDistritoId,
} from './distritoContext'
import type { DistritoContextValue } from './distritoContext'

/**
 * Lee el distrito guardado. `localStorage` puede no existir o lanzar (modo
 * privado, cuota, políticas del navegador): cualquier fallo o un id que ya no
 * está en el registro vuelve al distrito por defecto.
 */
function leerDistritoGuardado(): DistritoId {
  try {
    const guardado = window.localStorage.getItem(CLAVE_DISTRITO_STORAGE)
    return esDistritoId(guardado) ? guardado : DISTRITO_POR_DEFECTO
  } catch {
    return DISTRITO_POR_DEFECTO
  }
}

function guardarDistrito(id: DistritoId): void {
  try {
    window.localStorage.setItem(CLAVE_DISTRITO_STORAGE, id)
  } catch {
    // Sin persistencia: el distrito sigue activo durante la sesión.
  }
}

/** Provee el distrito activo (comodidad de navegación: no es un permiso). */
export function DistritoProvider({ children }: { children: ReactNode }) {
  const [distritoId, setDistritoId] = useState<DistritoId>(leerDistritoGuardado)

  const setDistrito = useCallback((id: DistritoId) => {
    if (!esDistritoId(id)) return
    setDistritoId(id)
    guardarDistrito(id)
  }, [])

  const valor = useMemo<DistritoContextValue>(
    () => ({
      distritoId,
      distrito: getDistrito(distritoId),
      setDistrito,
      distritos: DISTRITOS,
    }),
    [distritoId, setDistrito],
  )

  return <DistritoContext.Provider value={valor}>{children}</DistritoContext.Provider>
}
