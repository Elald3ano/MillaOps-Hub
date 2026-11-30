# MillaOps Hub — Reglas Globales de Código

1. **Invariantes Inviolables:**
   - Todo cruce territorial usa `limpiarBarrio` y `limpiarTexto` de `src/lib/normalizer.ts`.
   - Únicamente se permiten las 29 sucursales autorizadas de `src/lib/zonasPermitidas.ts`.
   - **Células Territoriales** (el modelo de cuadrillas flotantes por servicio específico queda
     formalmente retirado de la interfaz):
     - 🛵 **Operador de Zona (Moto):** titular absoluto del 100% de los servicios del barrio
       asignado (`tipo_servicio = NULL`).
     - 🚛 **Patrulla de Zona (Carro):** célula de supervisión, escalera y apoyo pesado multiciudad.
2. **Tipado Estricto:** Prohibido el uso de `any` o conversiones no seguras (`as any`).
3. **Carga Diferida:** `jspdf` y `xlsx` se importan ÚNICAMENTE de forma dinámica (`import()`).
4. **Referencia Técnica:** Consulta siempre `ARCHITECTURE.md` antes de proponer cambios de estructura.

## Verificación obligatoria

Antes de declarar cualquier cambio como terminado, ejecuta:

```sh
npm run build && npm run lint
```

Ambos deben terminar en **0 errores y 0 warnings**.
