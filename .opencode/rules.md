# MillaOps Hub — Reglas Globales de Código

1. **Invariantes Inviolables:**
   - Todo cruce territorial usa `limpiarBarrio` y `limpiarTexto` de `src/lib/normalizer.ts`.
   - **Jurisdicción por distrito:** vive en el registro `src/config/distritos.ts`
     (Cali Sur: 29 sucursales; Eje Cafetero: 29), con sus alias y ciudades excluidas.
     Se lee SIEMPRE del distrito activo; nada se fija en Cali.
     - Canonizar la ciudad antes de escribir: `canonicaGlobal`.
     - Vistas y filtros: `canonicaEnDistrito` / `esCiudadDeDistrito`.
     - Claves: `claveCiudadEnDistrito` / `claveBarrioEnDistrito`
       (`${limpiarTexto(canónica)}|${limpiarBarrio(barrio)}`).
   - **Células Territoriales:** un único titular por barrio (Operador de Zona, regla general);
     la Patrulla de Zona supervisa a sus operadores y no tiene barrios propios.
2. **Tipado Estricto:** Prohibido el uso de `any` o conversiones no seguras (`as any`).
3. **Carga Diferida:** `jspdf` y `xlsx` se importan ÚNICAMENTE de forma dinámica (`import()`).
4. **Referencia Técnica:** Consulta siempre `ARCHITECTURE.md` antes de proponer cambios de estructura.

## Verificación obligatoria

Antes de declarar cualquier cambio como terminado, ejecuta:

```sh
npm run build && npm run lint
```

Ambos deben terminar en **0 errores y 0 warnings**.
