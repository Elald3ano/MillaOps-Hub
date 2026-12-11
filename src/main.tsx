import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { AppPorDistrito } from './AppPorDistrito.tsx'
import { AuthGate } from './components/auth/AuthGate.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { DistritoProvider } from './context/DistritoProvider.tsx'

const rootElement = document.getElementById('root')

if (!rootElement) {
  throw new Error('No se encontró el elemento #root en index.html.')
}

createRoot(rootElement).render(
  <StrictMode>
    <ErrorBoundary>
      <AuthGate>
        <DistritoProvider>
          <AppPorDistrito />
        </DistritoProvider>
      </AuthGate>
    </ErrorBoundary>
  </StrictMode>,
)
