import { isAuthApiError, isAuthError, isAuthRetryableFetchError } from '@supabase/supabase-js'

export const MENSAJE_CREDENCIALES = 'Correo o contraseña incorrectos'
export const MENSAJE_RED = 'No se pudo conectar. Intenta de nuevo.'
export const MENSAJE_LIMITE = 'Demasiados intentos. Espera un momento e intenta de nuevo.'

/**
 * Traduce el error de Supabase Auth a un mensaje que no revela si el correo
 * existe: cualquier rechazo de credenciales (usuario inexistente, contraseña
 * mala, correo sin confirmar…) muestra el mismo texto genérico. Solo se
 * distinguen los fallos de red/servidor y el límite de intentos, que no dicen
 * nada sobre la cuenta.
 */
export function mensajeDeErrorLogin(error: unknown): string {
  if (isAuthRetryableFetchError(error)) return MENSAJE_RED
  if (isAuthApiError(error)) {
    if (error.status === 429) return MENSAJE_LIMITE
    if (error.status >= 500) return MENSAJE_RED
    return MENSAJE_CREDENCIALES
  }
  // Excepción distinta de un error de Auth (p. ej. `fetch` falló antes de llegar).
  return MENSAJE_RED
}

/**
 * Diagnóstico del login: SOLO en desarrollo (`import.meta.env.DEV`) registra el
 * código y el estado reales de auth-js, que la pantalla oculta a propósito. En
 * producción no registra nada (el bundler elimina el cuerpo). Nunca incluye el
 * correo, la contraseña ni el mensaje del error.
 */
export function registrarErrorLoginEnDev(error: unknown): void {
  if (!import.meta.env.DEV) return
  if (isAuthError(error)) {
    console.warn('[auth] login falló', { code: error.code, status: error.status })
  } else {
    console.warn('[auth] login falló (no es un error de Auth)', {
      tipo: error instanceof Error ? error.name : typeof error,
    })
  }
}
