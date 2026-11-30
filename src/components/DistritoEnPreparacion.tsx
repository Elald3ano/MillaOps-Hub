import { Construction } from 'lucide-react'
import { getDistrito } from '../config/distritos'
import { DISTRITO_POR_DEFECTO } from '../context/distritoContext'
import { useDistrito } from '../hooks/useDistrito'

/**
 * Estado vacío para distritos cuya carga de datos aún no está habilitada.
 * Sustituye a todos los módulos para que nadie vea datos de otro distrito ni
 * pueda cargar un informe que hoy borraría el despacho vigente.
 */
export function DistritoEnPreparacion() {
  const { distrito, setDistrito } = useDistrito()
  const porDefecto = getDistrito(DISTRITO_POR_DEFECTO)

  return (
    <section
      role="status"
      className="flex min-h-[50vh] flex-col items-center justify-center gap-4 rounded-2xl border-2 border-dashed bg-white px-6 py-16 text-center shadow-sm"
      style={{ borderColor: `${distrito.color}80` }}
    >
      <span
        className="flex size-14 items-center justify-center rounded-2xl"
        style={{ backgroundColor: `${distrito.color}1f`, color: distrito.color }}
      >
        <Construction className="size-7" />
      </span>
      <div className="max-w-md space-y-2">
        <h2 className="text-lg font-bold text-slate-900">
          📍 {distrito.nombre}: distrito en preparación
        </h2>
        <p className="text-sm leading-relaxed text-slate-600">
          Distrito en preparación: la carga de datos de este distrito se habilita en la próxima
          fase.
        </p>
      </div>
      <button
        type="button"
        onClick={() => setDistrito(porDefecto.id)}
        className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800"
      >
        Volver a {porDefecto.nombre}
      </button>
    </section>
  )
}
