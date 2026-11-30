import App from './App'
import { useDistrito } from './hooks/useDistrito'

/**
 * Monta `App` con `key = distrito activo`: al cambiar de distrito se descarta
 * TODO el estado del anterior (datos, filtros, cortes en memoria) y se cargan
 * los datos del nuevo desde cero. Así ningún dato de un distrito sobrevive en
 * la pantalla de otro, y una respuesta tardía del distrito anterior no puede
 * pisar la del actual.
 */
export function AppPorDistrito() {
  const { distritoId } = useDistrito()
  return <App key={distritoId} />
}
