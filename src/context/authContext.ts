import { createContext } from 'react'

export interface AuthContextValue {
  /** Correo de la sesión activa (el usuario compartido). */
  correo: string
  /**
   * Cierra la sesión de este dispositivo. Resuelve `true` si el servidor
   * también la dio de baja; `false` si no se pudo avisar al servidor (la
   * sesión local se borra igualmente).
   */
  cerrarSesion: () => Promise<boolean>
  /**
   * Cierra la sesión en TODOS los dispositivos. Resuelve `false` si el
   * servidor no la pudo revocar (la sesión de este dispositivo se borra igual).
   */
  cerrarSesionEnTodos: () => Promise<boolean>
}

export const AuthContext = createContext<AuthContextValue | null>(null)
