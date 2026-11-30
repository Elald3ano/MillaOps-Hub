import { useContext } from 'react'
import { DistritoContext } from '../context/distritoContext'
import type { DistritoContextValue } from '../context/distritoContext'

/** Distrito activo, su configuración, el setter y la lista del registro. */
export function useDistrito(): DistritoContextValue {
  const contexto = useContext(DistritoContext)
  if (!contexto) {
    throw new Error('useDistrito debe usarse dentro de <DistritoProvider>.')
  }
  return contexto
}
