import { useRef, useState, type ChangeEvent } from 'react'
import { FileSpreadsheet, Loader2, Play, TrendingUp, Trash2 } from 'lucide-react'
import type { ReglaConTecnico, Servicio, ServicioNuevo } from '../../types'
import type { ToastVariant } from '../ToastContainer'
import {
  calcularCierres,
  type ResultadoCierres,
} from '../../services/reconciliationService'
import { extraerFechaDeNombreSigma, formatearFechaHora } from '../../lib/dateParser'
import { guardarAuditoriaCierres } from '../../services/supabaseService'
import { useDistrito } from '../../hooks/useDistrito'
import { lineaExcluidas } from '../../services/intake/fuente'
import { cn } from '../../lib/utils'
import { RankingCierres } from './RankingCierres'
import { RadiografiaCierres } from './RadiografiaCierres'
import { BalanceNetoSucursales } from './BalanceNetoSucursales'
import { AlertasRendimiento } from './AlertasRendimiento'

interface AuditoriaCierresDashboardProps {
  serviciosActivos: Servicio[]
  // Órdenes cerradas del último reporte (solo memoria; reservado para futuras vistas).
  serviciosCerrados?: ServicioNuevo[]
  reglas: ReglaConTecnico[]
  notificar: (mensaje: string, variant?: ToastVariant) => void
  // Estado levantado a App para persistir entre pestañas.
  resultado: ResultadoCierres | null
  onResultado: (r: ResultadoCierres | null) => void
  corteAyerNombre: string
  corteHoyNombre: string
  onCorteAyerNombre: (s: string) => void
  onCorteHoyNombre: (s: string) => void
  fechaCorteAnterior: Date | null
  fechaCorteActual: Date | null
  onFechaCorteAnterior: (d: Date | null) => void
  onFechaCorteActual: (d: Date | null) => void
}

function formatearTamano(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

/** Convierte servicios recién parseados (sin id) en `Servicio` con ids sintéticos. */
function convertirAServicios(nuevos: ServicioNuevo[], prefijo: string): Servicio[] {
  return nuevos.map((s, i) => ({
    ...s,
    id: `${prefijo}-${i}-${s.numero_orden}`,
    lote_id: `corte-${prefijo}`,
  }))
}

/** "Corte anterior: X del distrito (Cali Sur) · ⚠️ N ignoradas" (formato del intake). */
function lineaCorte(
  etiqueta: string,
  delDistrito: number,
  ignoradas: number,
  nombreDistrito: string,
): string {
  const base = `${etiqueta}: ${delDistrito} del distrito (${nombreDistrito})`
  return ignoradas > 0 ? `${base} · ⚠️ ${ignoradas} ignoradas de otras ciudades` : base
}

/** Dropzone oscura compacta para subir el Excel de un corte. */
function Dropzone({
  archivo,
  onArchivo,
  deshabilitado,
}: {
  archivo: File | null
  onArchivo: (f: File | null) => void
  deshabilitado?: boolean
}) {
  const inputRef = useRef<HTMLInputElement>(null)

  function handleChange(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    if (f) onArchivo(f)
    e.target.value = ''
  }

  return (
    <div>
      <div
        role="button"
        tabIndex={0}
        onClick={() => !deshabilitado && inputRef.current?.click()}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !deshabilitado) inputRef.current?.click()
        }}
        className={cn(
          'flex min-h-[68px] cursor-pointer items-center gap-2 rounded-xl border-2 border-dashed px-3 py-2 text-left transition',
          deshabilitado ? 'pointer-events-none opacity-50' : 'hover:bg-white/5',
          archivo
            ? 'border-emerald-400/50 bg-emerald-500/5'
            : 'border-white/15 bg-white/5',
        )}
      >
        <FileSpreadsheet
          className={cn('size-5 shrink-0', archivo ? 'text-emerald-300' : 'text-slate-500')}
        />
        <div className="min-w-0">
          {archivo ? (
            <>
              <p className="truncate text-xs font-medium text-slate-200">{archivo.name}</p>
              <p className="text-[10px] text-slate-500">{formatearTamano(archivo.size)}</p>
            </>
          ) : (
            <p className="text-xs text-slate-400">Arrastra o haz clic para subir .xlsx o .csv</p>
          )}
        </div>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept=".xlsx,.xls,.csv"
        className="sr-only"
        onChange={handleChange}
        disabled={deshabilitado}
      />
      {archivo && (
        <button
          type="button"
          onClick={() => onArchivo(null)}
          disabled={deshabilitado}
          className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 transition hover:text-slate-200 disabled:opacity-50"
        >
          <Trash2 className="size-3" /> Quitar
        </button>
      )}
    </div>
  )
}

/** Auditoría de cierres y rendimiento: compara dos cortes en el tiempo. */
export function AuditoriaCierresDashboard({
  serviciosActivos,
  reglas,
  notificar,
  resultado,
  onResultado,
  corteAyerNombre,
  corteHoyNombre,
  onCorteAyerNombre,
  onCorteHoyNombre,
  fechaCorteAnterior,
  fechaCorteActual,
  onFechaCorteAnterior,
  onFechaCorteActual,
}: AuditoriaCierresDashboardProps) {
  // La auditoría se guarda en el distrito activo (la última se lee por distrito).
  const { distritoId, distrito } = useDistrito()
  const [archivoAyer, setArchivoAyer] = useState<File | null>(null)
  const [usarDespachoActivo, setUsarDespachoActivo] = useState(true)
  const [archivoHoy, setArchivoHoy] = useState<File | null>(null)
  const [procesando, setProcesando] = useState(false)
  const [tecnicoSeleccionadoId, setTecnicoSeleccionadoId] = useState<string | null>(null)

  const tecnicoSeleccionado = resultado?.metricasPorTecnico.find(
    (m) => m.tecnicoId === tecnicoSeleccionadoId,
  )
  const cerradosDelTecnico =
    resultado && tecnicoSeleccionadoId
      ? resultado.cerrados.filter((s) => s.tecnico_id === tecnicoSeleccionadoId)
      : []

  async function auditar() {
    if (!archivoAyer) {
      notificar('Sube el archivo del corte anterior (Ayer) para auditar.', 'error')
      return
    }
    if (!usarDespachoActivo && !archivoHoy) {
      notificar('Selecciona el archivo del corte actual (Hoy) o usa el despacho activo.', 'error')
      return
    }
    setProcesando(true)
    try {
      const { parseServiciosExcel } = await import('../../services/excelParser')

      // Cada corte se confina al distrito activo; las filas de otros distritos
      // se cuentan y se informan, igual que en el intake.
      const ayer = await parseServiciosExcel(archivoAyer, distritoId)
      const hoy = usarDespachoActivo ? null : await parseServiciosExcel(archivoHoy as File, distritoId)

      const resumenCortes = [
        lineaCorte('Corte anterior', ayer.servicios.length, ayer.ignoradas, distrito.nombre),
        lineaExcluidas(ayer.excluidas),
        hoy ? lineaCorte('Corte actual', hoy.servicios.length, hoy.ignoradas, distrito.nombre) : '',
        hoy ? lineaExcluidas(hoy.excluidas) : '',
      ].filter((l) => l !== '')

      // Un corte sin órdenes del distrito no se audita: el resultado sería
      // vacío sin explicación (p. ej. un reporte del Eje cargado en Cali Sur).
      if (ayer.servicios.length === 0 || (hoy && hoy.servicios.length === 0)) {
        notificar(
          `No se auditó: un corte no trae órdenes de ${distrito.nombre}.\n${resumenCortes.join('\n')}\nNo se modificó nada.`,
          'error',
        )
        return
      }

      const ayerServicios = convertirAServicios(ayer.servicios, 'ayer')
      let hoyServicios: Servicio[]
      if (hoy) {
        hoyServicios = convertirAServicios(hoy.servicios, 'hoy')
        onCorteHoyNombre(archivoHoy?.name ?? '')
      } else {
        hoyServicios = serviciosActivos
        onCorteHoyNombre('Despacho activo')
      }
      onCorteAyerNombre(archivoAyer.name)

      const res = calcularCierres(ayerServicios, hoyServicios, reglas, distritoId)
      // Se informa si hubo ignoradas (⚠️) o exclusiones por configuración (neutras).
      const huboOmitidas =
        ayer.ignoradas + ayer.excluidas.total + (hoy ? hoy.ignoradas + hoy.excluidas.total : 0) > 0
      const detalleCortes = huboOmitidas ? `\n${resumenCortes.join('\n')}` : ''

      // Fechas de corte: extrae la del nombre del archivo anterior (Sigma).
      const fechaAnterior = extraerFechaDeNombreSigma(archivoAyer.name)
      const fechaActual = usarDespachoActivo
        ? new Date()
        : (extraerFechaDeNombreSigma(archivoHoy?.name ?? '') ?? new Date())

      // Estado local inmediato (la UI se actualiza sin esperar la red).
      onResultado(res)
      onFechaCorteAnterior(fechaAnterior)
      onFechaCorteActual(fechaActual)
      setTecnicoSeleccionadoId(null)

      // Persistencia multiusuario en la nube.
      try {
        await guardarAuditoriaCierres(distritoId, {
          nombre_archivo_anterior: archivoAyer.name,
          fecha_corte_anterior: (fechaAnterior ?? new Date()).toISOString(),
          nombre_archivo_actual: usarDespachoActivo
            ? 'Despacho activo'
            : (archivoHoy?.name ?? ''),
          fecha_corte_actual: fechaActual.toISOString(),
          total_cerrados: res.cerrados.length,
          total_nuevos: res.nuevos.length,
          datos_resultado: res,
        })
        notificar(`Auditoría calculada y sincronizada en la nube.${detalleCortes}`, 'success')
      } catch (error) {
        notificar(
          `Auditoría calculada, pero no se pudo sincronizar en la nube: ${
            error instanceof Error ? error.message : 'error desconocido'
          }.${detalleCortes}`,
          'error',
        )
      }
    } catch (error) {
      notificar(
        error instanceof Error ? error.message : 'No se pudo auditar los cierres.',
        'error',
      )
    } finally {
      setProcesando(false)
    }
  }

  function toggleTecnico(id: string) {
    setTecnicoSeleccionadoId((prev) => (prev === id ? null : id))
  }

  return (
    <section className="space-y-4">
      {/* Barra superior de control */}
      <div className="rounded-2xl bg-slate-900 p-4 text-white shadow-lg ring-1 ring-white/10">
        <div className="mb-4 flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/15">
            <TrendingUp className="size-5 text-emerald-300" />
          </span>
          <div>
            <h2 className="text-base font-bold tracking-tight">
              Auditoría de Cierres y Rendimiento
            </h2>
            <p className="text-xs text-slate-400">
              Compara dos cortes en el tiempo para medir cierres y productividad
            </p>
          </div>
        </div>

        {/* Zonas de carga */}
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-xl bg-white/5 p-3 ring-1 ring-white/10">
            <p className="mb-2 text-xs font-semibold text-slate-300">Corte Anterior (Ayer)</p>
            <Dropzone
              archivo={archivoAyer}
              onArchivo={setArchivoAyer}
              deshabilitado={procesando}
            />
          </div>

          <div className="rounded-xl bg-white/5 p-3 ring-1 ring-white/10">
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-300">Corte Actual (Hoy)</p>
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={usarDespachoActivo}
                  onChange={(e) => setUsarDespachoActivo(e.target.checked)}
                  disabled={procesando}
                  className="size-3.5 accent-emerald-500"
                />
                Usar despacho activo
              </label>
            </div>
            {usarDespachoActivo ? (
              <div className="flex min-h-[68px] items-center gap-2 rounded-xl border-2 border-dashed border-white/15 bg-white/5 px-3 py-2">
                <FileSpreadsheet className="size-5 shrink-0 text-slate-500" />
                <p className="text-xs text-slate-400">
                  {serviciosActivos.length} órdenes cargadas en el despacho activo
                </p>
              </div>
            ) : (
              <Dropzone
                archivo={archivoHoy}
                onArchivo={setArchivoHoy}
                deshabilitado={procesando}
              />
            )}
          </div>
        </div>

        {/* Acción y chips resumen */}
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void auditar()}
            disabled={procesando}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {procesando ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Play className="size-4" />
            )}
            Auditar Cierres
          </button>

          {resultado && (
            <>
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
                Total {resultado.cerrados.length} servicios cerrados
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/15 px-3 py-2 text-xs font-semibold text-sky-300 ring-1 ring-sky-500/30">
                {resultado.nuevos.length} nuevos ingresos
              </span>
              {fechaCorteAnterior && fechaCorteActual && (
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-2 text-xs font-semibold text-slate-200 ring-1 ring-white/15">
                  ⏱️ Rango: {formatearFechaHora(fechaCorteAnterior)} ➔{' '}
                  {formatearFechaHora(fechaCorteActual)}
                </span>
              )}
              <span className="text-[11px] text-slate-500">
                {corteAyerNombre || 'Ayer'} → {corteHoyNombre || 'Hoy'}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Layout asimétrico: izquierda (ranking + balance + alertas) y derecha sticky (radiografía) */}
      {resultado ? (
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-5">
            <RankingCierres
              metricas={resultado.metricasPorTecnico}
              cerrados={resultado.cerrados}
              tecnicoSeleccionadoId={tecnicoSeleccionadoId}
              onSeleccionarTecnico={toggleTecnico}
            />
            <BalanceNetoSucursales balance={resultado.balancePorCiudad} />
            <AlertasRendimiento
              metricas={resultado.metricasPorTecnico}
              cerrados={resultado.cerrados}
            />
          </div>

          <div className="lg:col-span-7 lg:sticky lg:top-24">
            <RadiografiaCierres
              tecnicoId={tecnicoSeleccionado?.tecnicoId ?? null}
              tecnicoNombre={tecnicoSeleccionado?.nombre ?? null}
              cerrados={cerradosDelTecnico}
              onVerGlobal={() => setTecnicoSeleccionadoId(null)}
            />
          </div>
        </div>
      ) : (
        <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-slate-300 bg-white p-8 text-center">
          <TrendingUp className="size-8 text-slate-300" />
          <p className="text-sm font-medium text-slate-600">
            Carga el corte anterior y pulsa «Auditar Cierres»
          </p>
          <p className="max-w-sm text-xs text-slate-400">
            La auditoría compara el archivo de Ayer contra el despacho activo (Hoy) para detectar
            servicios cerrados, nuevos ingresos y medir la productividad por técnico.
          </p>
        </div>
      )}
    </section>
  )
}
