import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { RefreshCw, ShieldAlert } from 'lucide-react'
import { AuthContext } from '../../context/authContext'
import type { AuthContextValue } from '../../context/authContext'
import { isSupabaseConfigured, supabase } from '../../lib/supabase'
import { LoginForm } from './LoginForm'

const AVISO_LOCAL =
  'Se cerró la sesión en este dispositivo, pero no se pudo avisar al servidor.'
const AVISO_GLOBAL =
  'Se cerró la sesión en este dispositivo, pero no se pudo cerrar en los demás. ' +
  'Inicia sesión y vuelve a intentarlo.'

/**
 * Puerta de acceso: nada de la app (ni `DistritoProvider`) se monta sin sesión.
 *
 * Al cerrar sesión, `children` se desmonta por completo: todo el estado de la
 * app (servicios, técnicos, reglas, auditorías, filtros, selecciones) vive en
 * componentes y se destruye con ellos. La app no tiene caché de datos fuera
 * del árbol de React (sin React Query, SWR ni stores globales).
 *
 * Estado de sesión: `undefined` = comprobando · `null` = sin sesión ·
 * `string` = con sesión (correo; puede ser '' si la cuenta no tiene correo).
 */
export function AuthGate({ children }: { children: ReactNode }) {
  // Sin Supabase configurado no hay nada que comprobar: se arranca sin sesión.
  const [correo, setCorreo] = useState<string | null | undefined>(
    isSupabaseConfigured ? undefined : null,
  )
  const [aviso, setAviso] = useState<string | null>(null)

  useEffect(() => {
    if (!isSupabaseConfigured) return
    let activo = true

    // Cubre el alta inicial, el login, el cierre de sesión (en esta u otra
    // pestaña), el refresco del token y el fallo del refresco (SIGNED_OUT):
    // todos terminan en `correo` y la pantalla se decide desde ahí.
    // El callback solo actualiza estado: no invoca métodos de `supabase.auth`
    // (podría bloquearse esperando el candado interno del cliente).
    const { data } = supabase.auth.onAuthStateChange((_evento, sesion) => {
      if (!activo) return
      setCorreo(sesion ? (sesion.user.email ?? '') : null)
      if (sesion) setAviso(null)
    })

    supabase.auth
      .getSession()
      .then(({ data: { session } }) => {
        if (!activo) return
        // No pisa un estado más reciente que ya haya llegado por el evento.
        setCorreo((actual) => (actual !== undefined ? actual : session ? (session.user.email ?? '') : null))
      })
      .catch(() => {
        if (activo) setCorreo((actual) => (actual !== undefined ? actual : null))
      })

    return () => {
      activo = false
      data.subscription.unsubscribe()
    }
  }, [])

  // `signOut` borra la sesión local aunque el servidor no responda; el evento
  // SIGNED_OUT devuelve al login. Aquí solo se informa si el servidor falló.
  const cerrarSesion = useCallback(async () => {
    const { error } = await supabase.auth.signOut({ scope: 'local' })
    if (error) setAviso(AVISO_LOCAL)
    return !error
  }, [])

  const cerrarSesionEnTodos = useCallback(async () => {
    const { error } = await supabase.auth.signOut({ scope: 'global' })
    if (error) setAviso(AVISO_GLOBAL)
    return !error
  }, [])

  const valor = useMemo<AuthContextValue | null>(
    () => (typeof correo === 'string' ? { correo, cerrarSesion, cerrarSesionEnTodos } : null),
    [correo, cerrarSesion, cerrarSesionEnTodos],
  )

  if (!isSupabaseConfigured) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-900 px-4 text-white">
        <div className="flex max-w-sm items-start gap-3 rounded-2xl bg-white/5 p-6 ring-1 ring-white/10">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-amber-300" />
          <p className="text-sm text-slate-200">
            Supabase no está configurado. Define <code className="font-mono">VITE_SUPABASE_URL</code> y{' '}
            <code className="font-mono">VITE_SUPABASE_ANON_KEY</code> para iniciar sesión.
          </p>
        </div>
      </main>
    )
  }

  if (correo === undefined) {
    return (
      <main
        role="status"
        className="flex min-h-screen items-center justify-center gap-2 bg-slate-900 text-sm text-slate-300"
      >
        <RefreshCw className="size-4 animate-spin" />
        Verificando sesión…
      </main>
    )
  }

  if (valor === null) return <LoginForm aviso={aviso} />

  return <AuthContext.Provider value={valor}>{children}</AuthContext.Provider>
}
