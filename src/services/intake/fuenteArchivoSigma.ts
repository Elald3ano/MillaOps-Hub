import type { FuenteIntake } from './fuente'

/**
 * Fuente de intake basada en el archivo exportado de Sigma (.xlsx/.xls/.csv).
 * El parser (y con él `xlsx`) se carga de forma diferida al leer.
 */
export function crearFuenteArchivoSigma(file: File): FuenteIntake {
  return {
    descripcion: file.name,
    async leer({ distrito, tiposInstalaciones, tiposCierres, ciudadFiltro }) {
      const { parseServiciosSigma } = await import('../excelParser')
      const resultado = await parseServiciosSigma(file, {
        distrito,
        ciudadFiltro,
        tiposInstalaciones,
        tiposCierres,
      })
      return {
        abiertos: resultado.abiertos,
        cerrados: resultado.cerrados,
        instalaciones: resultado.instalaciones,
        cierresRecientes: resultado.cierresRecientes,
        ignoradas: resultado.ignoradas,
        excluidas: resultado.excluidas,
      }
    },
  }
}
