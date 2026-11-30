import { useRef, useState, type ChangeEvent } from 'react'
import { Construction, Eye, Loader2 } from 'lucide-react'
import { getDistrito } from '../config/distritos'
import { DISTRITO_POR_DEFECTO } from '../context/distritoContext'
import { useDistrito } from '../hooks/useDistrito'
import {
  previsualizarIntake,
  type PrevisualizacionIntake,
} from '../services/intake/ejecutarIntake'
import { crearFuenteArchivoSigma } from '../services/intake/fuenteArchivoSigma'
import { lineaExcluidas } from '../services/intake/fuente'
import {
  getReglas,
  obtenerMapaCategorias,
  obtenerTiposCierresTecnicos,
  obtenerTiposInstalaciones,
  obtenerTiposNoDespachables,
} from '../services/supabaseService'

/**
 * Estado vacío para distritos cuya carga de datos aún no está habilitada.
 * Sustituye a todos los módulos para que nadie vea datos de otro distrito ni
 * pueda cargar un informe que hoy borraría el despacho vigente.
 *
 * Ofrece una PREVISUALIZACIÓN sin escrituras: lee el reporte, aplica el filtro
 * de categorías y la matriz del distrito, y muestra por ciudad cuántas órdenes
 * quedarían sin asignar. El bloqueo de `faseIntake.ts` no cambia.
 */
export function DistritoEnPreparacion() {
  const { distrito, distritoId, setDistrito } = useDistrito()
  const porDefecto = getDistrito(DISTRITO_POR_DEFECTO)
  const inputRef = useRef<HTMLInputElement>(null)
  const [procesando, setProcesando] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [vista, setVista] = useState<{ archivo: string; datos: PrevisualizacionIntake } | null>(null)

  async function previsualizar(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setProcesando(true)
    setError(null)
    try {
      // Solo lecturas: tipos, categorías y reglas del distrito.
      const [tiposNoDespachables, tiposInstalaciones, tiposCierres, reglas, mapa] =
        await Promise.all([
          obtenerTiposNoDespachables().catch(() => new Set<string>()),
          obtenerTiposInstalaciones().catch(() => new Set<string>()),
          obtenerTiposCierresTecnicos().catch(() => new Set<string>()),
          getReglas(distritoId),
          obtenerMapaCategorias().catch(() => new Map<string, string>()),
        ])
      const datos = await previsualizarIntake({
        fuente: crearFuenteArchivoSigma(file),
        distrito: distritoId,
        tiposNoDespachables,
        tiposInstalaciones,
        tiposCierres,
        reglas,
        tiposClasificados: new Set(mapa.keys()),
      })
      setVista({ archivo: file.name, datos })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo previsualizar el reporte.')
    } finally {
      setProcesando(false)
    }
  }

  const datos = vista?.datos
  const totalAbiertas = datos?.porCiudad.reduce((acc, c) => acc + c.abiertas, 0) ?? 0
  const totalSinAsignar = datos?.porCiudad.reduce((acc, c) => acc + c.sinAsignar, 0) ?? 0
  const excluidasTxt = datos ? lineaExcluidas(datos.excluidas) : ''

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
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={procesando}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:opacity-60"
        >
          {procesando ? <Loader2 className="size-4 animate-spin" /> : <Eye className="size-4" />}
          Previsualizar reporte (sin guardar)
        </button>
        <button
          type="button"
          onClick={() => setDistrito(porDefecto.id)}
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800"
        >
          Volver a {porDefecto.nombre}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          className="sr-only"
          onChange={(e) => void previsualizar(e)}
        />
      </div>

      {error && <p className="text-sm text-rose-600">{error}</p>}

      {datos && (
        <div className="w-full max-w-2xl space-y-3 text-left">
          <p className="text-xs text-slate-500">
            Previsualización de <span className="font-medium">{vista.archivo}</span> · nada se
            guardó.
          </p>
          <p className="text-sm text-slate-700">
            ✅ {datos.cargadas} órdenes de {datos.nombreDistrito}
            {datos.ignoradas > 0 && ` · ⚠️ ${datos.ignoradas} ignoradas de otras ciudades`}
            {datos.omitidasPorCategoria > 0 &&
              ` · ${datos.omitidasPorCategoria} abiertas omitidas por categoría`}
          </p>
          {excluidasTxt && <p className="text-sm text-slate-500">{excluidasTxt}</p>}

          <div className="overflow-hidden rounded-xl border border-slate-200">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2 text-left">Ciudad</th>
                  <th className="px-3 py-2 text-right">Abiertas</th>
                  <th className="px-3 py-2 text-right">Asignadas</th>
                  <th className="px-3 py-2 text-right">Sin asignar</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {datos.porCiudad.map((c) => (
                  <tr key={c.ciudad}>
                    <td className="px-3 py-1.5 text-slate-800">
                      {c.ciudad} → {c.sinAsignar} sin asignar
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{c.abiertas}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{c.asignadas}</td>
                    <td className="px-3 py-1.5 text-right font-semibold tabular-nums">
                      {c.sinAsignar}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-50 font-semibold">
                <tr>
                  <td className="px-3 py-2">Total</td>
                  <td className="px-3 py-2 text-right tabular-nums">{totalAbiertas}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {totalAbiertas - totalSinAsignar}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{totalSinAsignar}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          {datos.sinClasificar.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <p className="font-semibold">
                Sin Clasificar: {datos.sinClasificar.length} tipos (entran al despacho por
                fail-open)
              </p>
              <ul className="mt-1 list-inside list-disc">
                {datos.sinClasificar.map((t) => (
                  <li key={t.tipo}>
                    {t.tipo} · {t.ordenes} órdenes
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
