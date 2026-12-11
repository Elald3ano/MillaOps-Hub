import { useState } from 'react'
import type { FormEvent } from 'react'
import { Layers, LogIn } from 'lucide-react'
import { mensajeDeErrorLogin, registrarErrorLoginEnDev } from '../../lib/authErrores'
import { supabase } from '../../lib/supabase'

/** Pantalla de acceso (usuario único compartido). Sin registro ni recuperación. */
export function LoginForm({ aviso }: { aviso?: string | null }) {
  const [correo, setCorreo] = useState('')
  const [clave, setClave] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (enviando) return
    setEnviando(true)
    setError(null)
    try {
      const { error: falla } = await supabase.auth.signInWithPassword({
        email: correo.trim(),
        password: clave,
      })
      // Con éxito, `AuthGate` recibe la sesión por `onAuthStateChange` y
      // desmonta este formulario: no hay nada más que hacer aquí.
      if (falla) {
        registrarErrorLoginEnDev(falla)
        setError(mensajeDeErrorLogin(falla))
        setClave('')
      }
    } catch (excepcion) {
      registrarErrorLoginEnDev(excepcion)
      setError(mensajeDeErrorLogin(excepcion))
      setClave('')
    } finally {
      setEnviando(false)
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-900 px-4 py-10 text-white">
      <div className="w-full max-w-sm rounded-2xl bg-white/5 p-6 shadow-2xl ring-1 ring-white/10 sm:p-8">
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          <span className="flex size-12 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/15">
            <Layers className="size-6 text-emerald-300" />
          </span>
          <div>
            <h1 className="text-xl font-bold tracking-tight">
              <span className="text-white">MillaOps</span>{' '}
              <span className="bg-gradient-to-r from-cyan-300 to-emerald-300 bg-clip-text text-transparent">
                Hub
              </span>
            </h1>
            <p className="mt-1 text-xs text-slate-400">Seguimiento de Servicios Última Milla</p>
          </div>
        </div>

        {aviso && (
          <p
            role="status"
            className="mb-4 rounded-lg bg-amber-500/15 px-3 py-2 text-xs text-amber-200 ring-1 ring-amber-500/30"
          >
            {aviso}
          </p>
        )}

        <form onSubmit={(e) => void enviar(e)} className="space-y-4" noValidate>
          <div>
            <label htmlFor="login-correo" className="mb-1 block text-xs font-semibold text-slate-300">
              Correo
            </label>
            <input
              id="login-correo"
              type="email"
              inputMode="email"
              autoComplete="username"
              autoFocus
              required
              value={correo}
              onChange={(e) => setCorreo(e.target.value)}
              disabled={enviando}
              className="w-full rounded-lg bg-slate-800 px-3 py-2 text-sm text-white ring-1 ring-white/10 outline-none placeholder:text-slate-500 focus:ring-2 focus:ring-emerald-400 disabled:opacity-60"
            />
          </div>

          <div>
            <label htmlFor="login-clave" className="mb-1 block text-xs font-semibold text-slate-300">
              Contraseña
            </label>
            <input
              id="login-clave"
              type="password"
              autoComplete="current-password"
              required
              value={clave}
              onChange={(e) => setClave(e.target.value)}
              disabled={enviando}
              className="w-full rounded-lg bg-slate-800 px-3 py-2 text-sm text-white ring-1 ring-white/10 outline-none placeholder:text-slate-500 focus:ring-2 focus:ring-emerald-400 disabled:opacity-60"
            />
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-lg bg-red-500/15 px-3 py-2 text-xs text-red-200 ring-1 ring-red-500/30"
            >
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={enviando || correo.trim() === '' || clave === ''}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-3 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <LogIn className="size-4" />
            {enviando ? 'Entrando…' : 'Entrar'}
          </button>
        </form>
      </div>
    </main>
  )
}
