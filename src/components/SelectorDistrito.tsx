import { ChevronDown } from 'lucide-react'
import { useDistrito } from '../hooks/useDistrito'
import { esDistritoId } from '../context/distritoContext'
import { cn } from '../lib/utils'

/**
 * Selector de distrito de la cabecera ("📍 <Distrito> ▾"). Se alimenta solo del
 * registro `src/config/distritos.ts`: agregar un distrito es configuración.
 * Es una comodidad de navegación, no un permiso.
 */
export function SelectorDistrito({ deshabilitado = false }: { deshabilitado?: boolean }) {
  const { distritoId, distrito, setDistrito, distritos } = useDistrito()

  return (
    <label
      className={cn(
        'relative inline-flex items-center gap-2 rounded-lg bg-white/5 py-2 pr-8 pl-3 text-xs font-semibold ring-1 transition',
        deshabilitado ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-white/10',
      )}
      style={{ boxShadow: `inset 0 0 0 1px ${distrito.color}66` }}
      title={deshabilitado ? 'Espera a que termine la carga en curso' : 'Cambiar de distrito'}
    >
      <span aria-hidden="true">📍</span>
      <span
        aria-hidden="true"
        className="size-2.5 shrink-0 rounded-full"
        style={{ backgroundColor: distrito.color }}
      />
      <span className="sr-only">Distrito activo</span>
      <select
        value={distritoId}
        disabled={deshabilitado}
        onChange={(e) => {
          const valor = e.target.value
          if (esDistritoId(valor)) setDistrito(valor)
        }}
        className="cursor-pointer appearance-none bg-transparent pr-1 text-xs font-semibold text-white outline-none disabled:cursor-not-allowed"
        style={{ color: distrito.color }}
      >
        {distritos.map((d) => (
          <option key={d.id} value={d.id} className="bg-slate-900 text-white">
            {d.nombre}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2"
        style={{ color: distrito.color }}
      />
    </label>
  )
}
