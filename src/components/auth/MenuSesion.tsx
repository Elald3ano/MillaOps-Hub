import { useState } from 'react'
import { LogOut } from 'lucide-react'
import { useAuth } from '../../hooks/useAuth'
import { cn } from '../../lib/utils'

/**
 * Sesión en la cabecera: correo (discreto), "Salir" y, aparte, "Cerrar sesión
 * en todos los dispositivos" con confirmación en línea (sin diálogos del
 * navegador). `deshabilitado` bloquea la salida mientras hay una carga en
 * curso, igual que el selector de distrito.
 */
export function MenuSesion({ deshabilitado = false }: { deshabilitado?: boolean }) {
  const { correo, cerrarSesion, cerrarSesionEnTodos } = useAuth()
  const [confirmando, setConfirmando] = useState(false)
  const [saliendo, setSaliendo] = useState(false)
  const bloqueado = deshabilitado || saliendo

  // Tras cerrar, `AuthGate` desmonta este componente: no hace falta restaurar
  // el estado local.
  async function salir(accion: () => Promise<boolean>) {
    setSaliendo(true)
    try {
      await accion()
    } finally {
      setSaliendo(false)
    }
  }

  if (confirmando) {
    return (
      <div
        role="group"
        aria-label="Confirmar cierre de sesión en todos los dispositivos"
        className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-500/10 px-3 py-1.5 ring-1 ring-amber-500/30"
      >
        <span className="text-xs font-medium text-amber-200">
          ¿Cerrar sesión en todos los dispositivos?
        </span>
        <button
          type="button"
          disabled={bloqueado}
          onClick={() => void salir(cerrarSesionEnTodos)}
          className="rounded-md bg-amber-500 px-2.5 py-1 text-xs font-semibold text-slate-900 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saliendo ? 'Cerrando…' : 'Sí, cerrar todas'}
        </button>
        <button
          type="button"
          disabled={saliendo}
          onClick={() => setConfirmando(false)}
          className="rounded-md bg-white/10 px-2.5 py-1 text-xs font-semibold text-white ring-1 ring-white/15 transition hover:bg-white/15 disabled:opacity-50"
        >
          Cancelar
        </button>
      </div>
    )
  }

  return (
    <div className="flex items-center gap-1.5">
      <span
        className="hidden max-w-[11rem] truncate text-[11px] text-slate-400 md:block"
        title={correo || 'Sesión activa'}
      >
        {correo || 'Sesión activa'}
      </span>
      <button
        type="button"
        disabled={bloqueado}
        onClick={() => void salir(cerrarSesion)}
        title={deshabilitado ? 'Espera a que termine la carga en curso' : 'Cerrar sesión en este dispositivo'}
        className={cn(
          'inline-flex items-center gap-1.5 rounded-lg bg-white/5 px-3 py-2 text-xs font-semibold text-white ring-1 ring-white/10 transition',
          bloqueado ? 'cursor-not-allowed opacity-60' : 'hover:bg-white/10',
        )}
      >
        <LogOut className="size-4" />
        {saliendo ? 'Saliendo…' : 'Salir'}
      </button>
      <button
        type="button"
        disabled={bloqueado}
        onClick={() => setConfirmando(true)}
        title={deshabilitado ? 'Espera a que termine la carga en curso' : 'Cerrar sesión en todos los dispositivos'}
        className="rounded-lg px-2 py-2 text-[11px] text-slate-400 underline-offset-2 transition hover:text-slate-200 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
      >
        En todos los dispositivos…
      </button>
    </div>
  )
}
