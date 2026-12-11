import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BarChart3, Boxes, ClipboardCheck, CodeXml, Database, FileText, Layers, Map as MapIcon, RefreshCw, ShieldCheck, ShieldAlert, TrendingUp, WifiOff } from 'lucide-react'
import { format } from 'date-fns'
import { es } from 'date-fns/locale'
import { DetalleTecnicoTerritorio } from './components/territorio/DetalleTecnicoTerritorio'
import { GestionTerritorial } from './components/territorio/GestionTerritorial'
import { AnaliticaDashboard } from './components/analitica/AnaliticaDashboard'
import { CierresTecnicos } from './components/analitica/CierresTecnicos'
import { AuditoriaCierresDashboard } from './components/cierres/AuditoriaCierresDashboard'
import { ToastContainer, type Toast, type ToastVariant } from './components/ToastContainer'
import { PdfExportModal } from './components/PdfExportModal'
import { SelectorDistrito } from './components/SelectorDistrito'
import { MenuSesion } from './components/auth/MenuSesion'
import { DistritoEnPreparacion } from './components/DistritoEnPreparacion'
import { useDistrito } from './hooks/useDistrito'
import { distritoConDatosHabilitados } from './config/faseIntake'
import { isSupabaseConfigured } from './lib/supabase'
import { ejecutarIntake, lineaResumenIntake } from './services/intake/ejecutarIntake'
import { lineaExcluidas } from './services/intake/fuente'
import { crearFuenteArchivoSigma } from './services/intake/fuenteArchivoSigma'
import {
  actualizarCategoriaServicio,
  eliminarNovedadInstalacion,
  getCiudadesActivas,
  getReglas,
  getServiciosActivos,
  getTecnicos,
  getUltimaAuditoriaCierres,  guardarNovedadInstalacion,
  obtenerCategoriasServicios,
  obtenerCierresRecientes,
  obtenerInstalacionesActivas,
  obtenerNovedadesInstalaciones,
  obtenerTiposCierresTecnicos,
  obtenerTiposInstalaciones,
  obtenerTiposNoDespachables,
  reasignarServiciosActivos,
} from './services/supabaseService'
import type { CategoriaConServicios, CierreTecnico, EntradaNovedadInstalacion, NovedadInstalacion, ReglaConTecnico, Servicio, ServicioNuevo, Tecnico } from './types'
import type { ResultadoCierres } from './services/reconciliationService'
import { cn } from './lib/utils'
import { limpiarTexto } from './lib/normalizer'

type EstadoConexion = 'conectando' | 'conectado' | 'error'
type VistaPrincipal = 'centro_mando' | 'instalaciones' | 'cierres_tecnicos' | 'territorio' | 'cierres'

// El Control de Instalaciones se carga solo al abrir su pestaña, para no
// inflar el bundle inicial (el resto de la app no depende de este módulo).
const ControlInstalaciones = lazy(() =>
  import('./components/instalaciones/ControlInstalaciones').then((m) => ({
    default: m.ControlInstalaciones,
  })),
)

const MAX_TOASTS = 4

function App() {
  // Distrito activo (comodidad de navegación). Mientras la carga por distrito
  // no exista (Fases 3 y 4), solo los distritos habilitados ven módulos y
  // datos: el resto ve "Distrito en preparación". Ver `config/faseIntake.ts`.
  const { distritoId } = useDistrito()
  const distritoBloqueado = !distritoConDatosHabilitados(distritoId)

  // Datos
  const [tecnicos, setTecnicos] = useState<Tecnico[]>([])
  const [reglas, setReglas] = useState<ReglaConTecnico[]>([])
  const [serviciosActivos, setServiciosActivos] = useState<Servicio[]>([])
  // Órdenes cerradas del último reporte: solo en memoria, para auditoría.
  const [serviciosCerrados, setServiciosCerrados] = useState<ServicioNuevo[]>([])
  // Cierres técnicos de la última semana (persistidos con ventana deslizante).
  const [cierresRecientes, setCierresRecientes] = useState<CierreTecnico[]>([])
  const [tiposCierres, setTiposCierres] = useState<Set<string>>(new Set())
  // Categorización de intake (fail-open): categorías + tipos excluidos del despacho.
  const [categorias, setCategorias] = useState<CategoriaConServicios[]>([])
  const [tiposNoDespachables, setTiposNoDespachables] = useState<Set<string>>(new Set())
  // Control de Instalaciones: claves de tipos de la categoría "Instalaciones y
  // Traslados" (para desviar el intake) + órdenes (persistidas con reemplazo
  // cíclico, para sobrevivir un F5).
  const [tiposInstalaciones, setTiposInstalaciones] = useState<Set<string>>(new Set())
  const [serviciosInstalaciones, setServiciosInstalaciones] = useState<ServicioNuevo[]>([])
  // Novedades de instalación persistidas, indexadas por número de orden.
  const [novedadesInstalaciones, setNovedadesInstalaciones] = useState<
    Map<string, NovedadInstalacion>
  >(new Map())

  // UI
  const [cargando, setCargando] = useState(true)
  const [procesando, setProcesando] = useState(false)
  const [sincronizando, setSincronizando] = useState(false)
  const [conexion, setConexion] = useState<EstadoConexion>('conectando')
  const [toasts, setToasts] = useState<Toast[]>([])
  const toastId = useRef(0)
  const [pdfAbierto, setPdfAbierto] = useState(false)

  // Navegación principal + Gestión Territorial
  const [vistaActiva, setVistaActiva] = useState<VistaPrincipal>('centro_mando')
  const [tecnicoSeleccionadoId, setTecnicoSeleccionadoId] = useState<string | null>(null)

  // Auditoría de Cierres: estado levantado para persistir entre pestañas.
  const [resultadoCierres, setResultadoCierres] = useState<ResultadoCierres | null>(null)
  const [corteAyerNombre, setCorteAyerNombre] = useState('')
  const [corteHoyNombre, setCorteHoyNombre] = useState('')
  const [fechaCorteAnterior, setFechaCorteAnterior] = useState<Date | null>(null)
  const [fechaCorteActual, setFechaCorteActual] = useState<Date | null>(null)
  const [ciudadesActivas, setCiudadesActivas] = useState<Record<string, string[]>>({})

  const notificar = useCallback((mensaje: string, variant: ToastVariant = 'info') => {
    const id = ++toastId.current
    setToasts((prev) => [...prev, { id, variant, mensaje }].slice(-MAX_TOASTS))
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 4500)
  }, [])

  const descartarToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const cargarDatos = useCallback(
    async (silencioso = false) => {
      if (!silencioso) setCargando(true)
      // Sin credenciales válidas no se intenta consultar: la UI muestra un banner.
      if (!isSupabaseConfigured) {
        setConexion('error')
        setCargando(false)
        return
      }
      try {
        const [
          tecnicosData,
          reglasData,
          serviciosData,
          ciudadesData,
          categoriasData,
          noDespachables,
          tiposInstalacionesData,
          novedadesData,
          instalacionesData,
          tiposCierresData,
          cierresData,
        ] = await Promise.all([
          getTecnicos(distritoId),
          getReglas(distritoId),
          getServiciosActivos(distritoId),
          getCiudadesActivas(distritoId),
          // Defensivo: si la migración de categorización aún no existe, no rompe la carga.
          obtenerCategoriasServicios().catch(() => null),
          obtenerTiposNoDespachables().catch(() => null),
          obtenerTiposInstalaciones().catch(() => null),
          // Tolerante: la tabla de novedades puede no existir (migración pendiente).
          obtenerNovedadesInstalaciones(),
          // Persistencia cíclica: recupera las instalaciones del distrito tras un F5.
          obtenerInstalacionesActivas(distritoId),
          // Claves de "Servicios Técnicos" para la ventana de cierres.
          obtenerTiposCierresTecnicos().catch(() => null),
          // Cierres de la última semana del distrito (degrada a [] si falta la tabla).
          obtenerCierresRecientes(distritoId),
        ])

        setTecnicos(tecnicosData)
        setReglas(reglasData)
        setServiciosActivos(serviciosData)
        setCiudadesActivas(ciudadesData)
        setCategorias(categoriasData ?? [])
        setTiposNoDespachables(noDespachables ?? new Set<string>())
        setTiposInstalaciones(tiposInstalacionesData ?? new Set<string>())
        setTiposCierres(tiposCierresData ?? new Set<string>())
        setNovedadesInstalaciones(novedadesData)
        setCierresRecientes(cierresData)
        // Hidratación tras un F5: solo si el tablero aún no tiene un reporte
        // de esta sesión (un Excel recién subido es más reciente).
        setServiciosInstalaciones((prev) => (prev.length > 0 ? prev : instalacionesData))
        setConexion('conectado')
      } catch (error) {
        // Nunca se propaga: la app sigue montada y muestra el estado de error.
        setConexion('error')
        notificar(
          error instanceof Error ? error.message : 'No se pudieron cargar los datos iniciales.',
          'error',
        )
      } finally {
        setCargando(false)
      }
    },
    [notificar, distritoId],
  )

  useEffect(() => {
    // Carga inicial desde Supabase: sincroniza con el sistema externo.
    // oxlint-disable-next-line react/set-state-in-effect
    void cargarDatos()
  }, [cargarDatos])

  // Hidrata la última auditoría guardada en la nube (persistencia tras F5 y
  // para compañeros). Silencioso si la tabla aún no existe (migración pendiente).
  const cargarUltimaAuditoria = useCallback(async () => {
    try {
      const ultima = await getUltimaAuditoriaCierres(distritoId)
      if (!ultima) return
      setResultadoCierres(ultima.datos_resultado)
      setCorteAyerNombre(ultima.nombre_archivo_anterior)
      setCorteHoyNombre(ultima.nombre_archivo_actual)
      setFechaCorteAnterior(
        ultima.fecha_corte_anterior ? new Date(ultima.fecha_corte_anterior) : null,
      )
      setFechaCorteActual(
        ultima.fecha_corte_actual ? new Date(ultima.fecha_corte_actual) : null,
      )
    } catch {
      // Silencioso: la tabla puede no existir aún (migración pendiente).
    }
  }, [distritoId])

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void cargarUltimaAuditoria()
  }, [cargarUltimaAuditoria])

  const tecnicoSeleccionado = useMemo(
    () => tecnicos.find((t) => t.id === tecnicoSeleccionadoId) ?? null,
    [tecnicos, tecnicoSeleccionadoId],
  )

  const refrescarTerritorio = useCallback(async () => {
    const [reglasData, tecnicosData, ciudadesData] = await Promise.all([
      getReglas(distritoId),
      getTecnicos(distritoId),
      getCiudadesActivas(distritoId),
    ])
    setReglas(reglasData)
    setTecnicos(tecnicosData)
    setCiudadesActivas(ciudadesData)
  }, [distritoId])

  const refrescarServicios = useCallback(async () => {
    const serviciosData = await getServiciosActivos(distritoId)
    setServiciosActivos(serviciosData)
  }, [distritoId])

  // Refresca territorio + servicios tras guardar una cuadrilla.
  const refrescarTrasGuardarCuadrilla = useCallback(async () => {
    await Promise.all([refrescarTerritorio(), refrescarServicios()])
  }, [refrescarTerritorio, refrescarServicios])

  // Refresca el directorio y selecciona al técnico recién creado.
  const handleTecnicoCreado = useCallback(
    async (nuevo: Tecnico) => {
      await refrescarTerritorio()
      setTecnicoSeleccionadoId(nuevo.id)
    },
    [refrescarTerritorio],
  )

  const volverAlDirectorio = useCallback(async () => {
    setTecnicoSeleccionadoId(null)
    await refrescarTerritorio()
  }, [refrescarTerritorio])

  const handleSincronizar = useCallback(async () => {
    setSincronizando(true)
    try {
      const { asignadas, desasignadas } = await reasignarServiciosActivos(distritoId)
      await refrescarServicios()
      notificar(
        `Matriz sincronizada: ${asignadas} asignadas, ${desasignadas} liberadas.`,
        'success',
      )
    } catch (error) {
      notificar(
        error instanceof Error ? error.message : 'No se pudo sincronizar las asignaciones.',
        'error',
      )
    } finally {
      setSincronizando(false)
    }
  }, [refrescarServicios, notificar, distritoId])

  // Persiste el cambio de categoría y refresca intake (categorías + exclusiones).
  const reasignarCategoria = useCallback(
    async (tipo: string, categoriaId: string) => {
      try {
        await actualizarCategoriaServicio(tipo, categoriaId)
        const [cats, noDisp] = await Promise.all([
          obtenerCategoriasServicios(),
          obtenerTiposNoDespachables(),
        ])
        setCategorias(cats)
        setTiposNoDespachables(noDisp)
        notificar(`"${tipo}" reasignado correctamente.`, 'success')
      } catch (error) {
        notificar(
          error instanceof Error ? error.message : 'No se pudo reasignar el tipo de servicio.',
          'error',
        )
        // Se propaga para que la tarjeta libere su estado de "actualizando".
        throw error
      }
    },
    [notificar],
  )

  // Tipos del despacho activo que no aparecen en ninguna categoría (fail-open).
  const sinClasificar = useMemo(() => {
    const clasificados = new Set<string>()
    for (const categoria of categorias) {
      for (const mapeo of categoria.tipos_servicio) {
        clasificados.add(limpiarTexto(mapeo.tipo_solicitud))
      }
    }

    const vistos = new Set<string>()
    const resultado: string[] = []
    for (const servicio of serviciosActivos) {
      const clave = limpiarTexto(servicio.tipo_servicio)
      if (!clave || clasificados.has(clave) || vistos.has(clave)) continue
      vistos.add(clave)
      resultado.push(servicio.tipo_servicio)
    }
    return resultado.sort((a, b) => a.localeCompare(b))
  }, [categorias, serviciosActivos])

  // Intake: la entrada de datos pasa por el adaptador (`FuenteIntake`) y el
  // orquestador `ejecutarIntake`, confinado al distrito activo. Las
  // protecciones (vacío, filas de otro distrito) viven en la capa de servicio.
  const handleProcesar = useCallback(
    async (file: File, ciudadFiltro: string | undefined): Promise<boolean> => {
      setProcesando(true)
      const nombre = `${file.name.replace(/\.(xlsx|xls|csv)$/i, '')} — ${format(new Date(), 'dd MMM yyyy HH:mm', { locale: es })}`

      try {
        // Reglas territoriales activas (si el estado local está vacío, se consulta).
        const reglasActivas = reglas.length > 0 ? reglas : await getReglas(distritoId)

        const resumen = await ejecutarIntake({
          fuente: crearFuenteArchivoSigma(file),
          distrito: distritoId,
          nombreLote: nombre,
          tiposNoDespachables,
          tiposInstalaciones,
          tiposCierres,
          reglas: reglasActivas,
          ciudadFiltro,
        })
        const linea = lineaResumenIntake(resumen)
        // Exclusiones por configuración (Villa Rica): línea neutra aparte, sin ⚠️.
        const neutra = lineaExcluidas(resumen.excluidas)
        const extra = neutra ? `\n${neutra}` : ''

        // El archivo no trae nada del distrito activo: no se tocó nada (ni la
        // base ni la memoria de la pantalla).
        if (resumen.despacho === 'vacio') {
          notificar(
            ciudadFiltro
              ? `El archivo no trae órdenes de "${ciudadFiltro}" en ${resumen.nombreDistrito} (⚠️ ${resumen.ignoradas} ignoradas de otras ciudades). No se modificó nada.${extra}`
              : `El archivo no trae órdenes de ${resumen.nombreDistrito}: 0 cargadas · ⚠️ ${resumen.ignoradas} ignoradas de otras ciudades. No se modificó nada.${extra}`,
            'error',
          )
          return false
        }

        // La memoria solo se reemplaza con conjuntos no vacíos: un reporte sin
        // instalaciones o sin cierres no vacía lo que ya se ve en pantalla.
        if (resumen.instalaciones.length > 0) setServiciosInstalaciones(resumen.instalaciones)
        if (resumen.cierresRecientes.length > 0) setCierresRecientes(resumen.cierresRecientes)
        // Las cerradas del reporte quedan en memoria para la auditoría.
        if (resumen.cerrados.length > 0) setServiciosCerrados(resumen.cerrados)
        for (const aviso of resumen.avisos) notificar(aviso, 'error')

        const instalacionesTxt =
          resumen.instalaciones.length > 0
            ? ` · ${resumen.instalaciones.length} instalaciones desviadas`
            : ''

        switch (resumen.despacho) {
          case 'reemplazado': {
            // Refrescar el estado con los servicios persistidos (ids reales).
            await cargarDatos(true)
            const omitidasTxt =
              resumen.omitidasPorCategoria > 0
                ? ` · ${resumen.omitidasPorCategoria} omitidas por categoría`
                : ''
            notificar(
              `${linea}. Despacho listo: ${resumen.despachadas} órdenes abiertas (${resumen.asignadas} asignadas) · ${resumen.cerrados.length} cerradas en auditoría${instalacionesTxt}${omitidasTxt}.${extra}`,
              'success',
            )
            return true
          }
          case 'sin_abiertas':
            notificar(
              `${linea}. Sin órdenes abiertas: ${resumen.cerrados.length} cerradas · ${resumen.cierresRecientes.length} en la última semana${instalacionesTxt}. El despacho vigente se conserva.${extra}`,
              'info',
            )
            return true
          case 'todo_excluido':
            notificar(
              `${linea}. Las ${resumen.abiertas} órdenes abiertas pertenecen a categorías excluidas del despacho: el despacho vigente se conserva.${extra}`,
              'error',
            )
            return false
          case 'error':
            notificar(`${linea}. ${resumen.errorDespacho ?? 'No se pudo cargar el despacho.'}${extra}`, 'error')
            return false
          default:
            return false
        }
      } catch (error) {
        notificar(
          error instanceof Error ? error.message : 'No se pudo procesar el archivo.',
          'error',
        )
        return false
      } finally {
        setProcesando(false)
      }
    },
    [reglas, cargarDatos, notificar, tiposNoDespachables, tiposInstalaciones, tiposCierres, distritoId],
  )

  // Guarda (upsert) una novedad de instalación y actualiza el mapa en memoria.
  const handleGuardarNovedad = useCallback(
    async (entrada: EntradaNovedadInstalacion) => {
      const guardada = await guardarNovedadInstalacion(entrada)
      setNovedadesInstalaciones((prev) => {
        const siguiente = new Map(prev)
        siguiente.set(guardada.orden_id, guardada)
        return siguiente
      })
    },
    [],
  )

  // Elimina la novedad de una orden (bloqueo superado) y la quita del mapa.
  const handleEliminarNovedad = useCallback(async (ordenId: string) => {
    await eliminarNovedadInstalacion(ordenId)
    setNovedadesInstalaciones((prev) => {
      const siguiente = new Map(prev)
      siguiente.delete(ordenId)
      return siguiente
    })
  }, [])

  const conexionInfo =
    conexion === 'conectado'
      ? { label: 'Supabase conectado', icon: ShieldCheck, classes: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30' }
      : conexion === 'error'
        ? { label: 'Sin conexión', icon: WifiOff, classes: 'bg-red-500/15 text-red-300 ring-red-500/30' }
        : { label: 'Conectando…', icon: ShieldAlert, classes: 'bg-amber-500/15 text-amber-300 ring-amber-500/30' }

  const IconoConexion = conexionInfo.icon

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900">
      {/* Header */}
      <header className="sticky top-0 z-30 bg-slate-900 text-white shadow-lg shadow-slate-900/10">
        <div className="mx-auto flex max-w-[1600px] flex-col gap-4 px-4 py-4 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/15">
              <Layers className="size-5 text-emerald-300" />
            </span>
            <div>
              <h1 className="text-lg font-bold tracking-tight">
                <span className="text-white">MillaOps</span>{' '}
                <span className="bg-gradient-to-r from-cyan-300 to-emerald-300 bg-clip-text text-transparent">
                  Hub
                </span>
              </h1>
              <p className="text-xs text-slate-400">Seguimiento de Servicios Última Milla</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Distrito activo: bloqueado mientras se procesa un informe, para
                que la carga en curso no cambie de distrito a mitad de camino. */}
            <SelectorDistrito deshabilitado={procesando} />

            {/* Sesión: correo y "Salir". También bloqueada durante una carga. */}
            <MenuSesion deshabilitado={procesando} />

            {!distritoBloqueado && (
            <>
            {/* Despacho activo */}
            <div className="flex items-center gap-2 rounded-lg bg-white/5 px-3 py-2 ring-1 ring-white/10">
              <Database className="size-4 shrink-0 text-slate-300" />
              <div className="min-w-0">
                <p className="text-[10px] font-medium tracking-wide text-slate-400 uppercase">
                  Despacho activo
                </p>
                <p className="text-xs font-semibold tabular-nums">
                  {serviciosActivos.length} órdenes
                </p>
              </div>
            </div>
            </>
            )}

            {/* Estado de conexión */}
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold ring-1',
                conexionInfo.classes,
              )}
              title={conexionInfo.label}
            >
              <IconoConexion className={cn('size-4', conexion === 'conectando' && 'animate-pulse')} />
              {conexionInfo.label}
            </span>

            {!distritoBloqueado && (
            <>
            <button
              type="button"
              onClick={() => setPdfAbierto(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-400"
            >
              <FileText className="size-4" />
              Exportar PDF
            </button>

            <button
              type="button"
              onClick={() => void handleSincronizar()}
              disabled={sincronizando || cargando}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw className={cn('size-4', sincronizando && 'animate-spin')} />
              Sincronizar Asignaciones
            </button>

            <button
              type="button"
              onClick={() => void cargarDatos()}
              disabled={cargando}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-2 text-xs font-semibold text-white ring-1 ring-white/15 transition hover:bg-white/15 disabled:opacity-50"
            >
              <RefreshCw className={cn('size-4', cargando && 'animate-spin')} />
              Actualizar
            </button>
            </>
            )}

            {/* Firma del autor (discreta, no invasiva) */}
            <a
              href="https://github.com/elald3ano"
              target="_blank"
              rel="noopener noreferrer"
              title="Diseñado y desarrollado por Daniel Córdoba (@elald3ano)"
              aria-label="Diseñado y desarrollado por Daniel Córdoba (@elald3ano). Abrir GitHub."
              className="group inline-flex items-center gap-2 rounded-lg bg-slate-800/60 px-3 py-2 text-xs ring-1 ring-white/10 transition hover:bg-slate-800 hover:ring-white/20"
            >
              <CodeXml className="size-4 shrink-0 text-slate-400 transition group-hover:text-white" />
              <span className="hidden leading-tight sm:block">
                <span className="block font-semibold text-slate-200">Daniel Córdoba</span>
                <span className="block text-[10px] text-slate-400">
                  Asistente Técnico Distrital
                </span>
              </span>
            </a>
          </div>
        </div>
      </header>

      {/* Contenido */}
      <main className="mx-auto max-w-[1600px] space-y-6 px-4 py-6 sm:px-6">
        {!isSupabaseConfigured && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900"
          >
            <ShieldAlert className="mt-0.5 size-5 shrink-0" />
            <div className="text-sm">
              <p className="font-semibold">Supabase no está configurado</p>
              <p className="mt-0.5 text-amber-800">
                Copia <code className="rounded bg-amber-100 px-1 font-mono">.env.example</code> a{' '}
                <code className="rounded bg-amber-100 px-1 font-mono">.env</code> y define{' '}
                <code className="rounded bg-amber-100 px-1 font-mono">VITE_SUPABASE_URL</code> y{' '}
                <code className="rounded bg-amber-100 px-1 font-mono">VITE_SUPABASE_ANON_KEY</code>.
                Luego reinicia el servidor de desarrollo.
              </p>
            </div>
          </div>
        )}

        {distritoBloqueado ? (
          <DistritoEnPreparacion />
        ) : cargando ? (
          <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-slate-500">
            <RefreshCw className="size-6 animate-spin" />
            <p className="text-sm">Cargando datos de Supabase…</p>
          </div>
        ) : (
          <>
            {/* Pestañas principales */}
            <nav className="flex w-fit flex-wrap gap-1 rounded-xl bg-white p-1 shadow-sm ring-1 ring-slate-200">
              {(
                [
                  { id: 'centro_mando', label: 'Centro de Mando', icon: BarChart3 },
                  { id: 'instalaciones', label: 'Control de Instalaciones', icon: Boxes },
                  { id: 'cierres_tecnicos', label: 'Cierres Técnicos', icon: ClipboardCheck },
                  { id: 'territorio', label: 'Gestión Territorial', icon: MapIcon },
                  { id: 'cierres', label: 'Auditoría de Cierres', icon: TrendingUp },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setVistaActiva(id)
                    setTecnicoSeleccionadoId(null)
                  }}
                  className={cn(
                    'flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition',
                    vistaActiva === id
                      ? 'bg-slate-900 text-white shadow-sm'
                      : 'text-slate-600 hover:bg-slate-100',
                  )}
                >
                  <Icon className="size-4" />
                  {label}
                </button>
              ))}
            </nav>

            {vistaActiva === 'centro_mando' ? (
              <AnaliticaDashboard
                servicios={serviciosActivos}
                tecnicos={tecnicos}
                ciudadesActivas={ciudadesActivas}
                procesando={procesando}
                onProcesarReporte={handleProcesar}
                notificar={notificar}
                resultadoCierres={resultadoCierres}
              />
            ) : vistaActiva === 'instalaciones' ? (
              <Suspense
                fallback={
                  <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-slate-500">
                    <RefreshCw className="size-6 animate-spin" />
                    <p className="text-sm">Cargando Control de Instalaciones…</p>
                  </div>
                }
              >
                <ControlInstalaciones
                  servicios={serviciosInstalaciones}
                  novedades={novedadesInstalaciones}
                  reglas={reglas}
                  tecnicos={tecnicos}
                  onGuardarNovedad={handleGuardarNovedad}
                  onEliminarNovedad={handleEliminarNovedad}
                  onProcesarReporte={handleProcesar}
                  procesando={procesando}
                  notificar={notificar}
                />
              </Suspense>
            ) : vistaActiva === 'cierres_tecnicos' ? (
              <CierresTecnicos
                cierres={cierresRecientes}
                reglas={reglas}
                tecnicos={tecnicos}
                notificar={notificar}
              />
            ) : vistaActiva === 'cierres' ? (
              <AuditoriaCierresDashboard
                serviciosActivos={serviciosActivos}
                serviciosCerrados={serviciosCerrados}
                reglas={reglas}
                notificar={notificar}
                resultado={resultadoCierres}
                onResultado={setResultadoCierres}
                corteAyerNombre={corteAyerNombre}
                corteHoyNombre={corteHoyNombre}
                onCorteAyerNombre={setCorteAyerNombre}
                onCorteHoyNombre={setCorteHoyNombre}
                fechaCorteAnterior={fechaCorteAnterior}
                fechaCorteActual={fechaCorteActual}
                onFechaCorteAnterior={setFechaCorteAnterior}
                onFechaCorteActual={setFechaCorteActual}
              />
            ) : tecnicoSeleccionado ? (
              <DetalleTecnicoTerritorio
                key={tecnicoSeleccionado.id}
                tecnico={tecnicoSeleccionado}
                tecnicos={tecnicos}
                reglas={reglas}
                servicios={serviciosActivos}
                ciudadesActivas={ciudadesActivas[tecnicoSeleccionado.id] ?? []}
                onVolver={() => void volverAlDirectorio()}
                notificar={notificar}
                onCambio={refrescarTrasGuardarCuadrilla}
                onActualizado={refrescarTerritorio}
              />
            ) : (
              <GestionTerritorial
                tecnicoSeleccionado={tecnicoSeleccionado}
                tecnicos={tecnicos}
                reglas={reglas}
                servicios={serviciosActivos}
                ciudadesActivas={ciudadesActivas}
                onSeleccionar={setTecnicoSeleccionadoId}
                onVolver={() => void volverAlDirectorio()}
                onCreado={handleTecnicoCreado}
                onCambio={refrescarTrasGuardarCuadrilla}
                onActualizado={refrescarTerritorio}
                categorias={categorias}
                sinClasificar={sinClasificar}
                onReasignarCategoria={reasignarCategoria}
                notificar={notificar}
              />
            )}
          </>
        )}
      </main>

      <PdfExportModal
        abierto={pdfAbierto && !distritoBloqueado}
        onCerrar={() => setPdfAbierto(false)}
        servicios={serviciosActivos}
        tecnicos={tecnicos}
        notificar={notificar}
      />

      <ToastContainer toasts={toasts} onDismiss={descartarToast} />
    </div>
  )
}

export default App
