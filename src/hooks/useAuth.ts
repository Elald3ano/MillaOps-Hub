import { useContext } from 'react'
import { AuthContext } from '../context/authContext'
import type { AuthContextValue } from '../context/authContext'

/** Sesión activa y acciones para cerrarla. Solo dentro de `<AuthGate>`. */
export function useAuth(): AuthContextValue {
  const contexto = useContext(AuthContext)
  if (!contexto) {
    throw new Error('useAuth debe usarse dentro de <AuthGate>.')
  }
  return contexto
}
