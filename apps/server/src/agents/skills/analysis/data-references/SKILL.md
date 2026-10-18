---
name: data-references
description: >
  Procedimiento para encadenar referencias de datos: descubrir los ids
  disponibles, describir una referencia, leer sus filas y derivar referencias
  nuevas (filtrar, agregar, unir, muestrear) hasta sostener con datos la
  respuesta de un análisis. Se activa cuando hay que transformar o verificar
  cifras con las herramientas de referencia, sobre la salida de un KPI o
  sobre una referencia base. No se activa para redactar informes ni para
  elegir el tipo de gráfico (para eso está la skill de graficación).
version: 0.1.0
idioma: es
entradas:
  obligatorias:
    - operacion_deseada
  opcionales:
    - kpiId
    - referenceId
salidas:
  - referencia_derivada
  - cifra_verificada
---

# Data References

## 1. Descubrir los ids de referencia

- **Base (durables):** `describe_database` lista cada base con `id`, `rowCount`, sus columnas (`name`, `type`) y su procedencia.
- **Derivadas:** `get_kpi` y las herramientas de derivación DEVUELVEN una referencia nueva en su campo `reference` (id, rowCount y columnas) junto a una vista previa de ≤ 10 filas. Los ids NO salen de `list_kpis`: esa herramienta solo entrega definiciones de KPI.

## 2. describe_reference ANTES de operar

Devuelve dos bloques, y se leen para decidir la operación:
- `reference`: `id`, `kind` (`base`/`derived`), `schema` con los nombres de columna y tipos EXACTOS, `rowCount` y procedencia.
- `statistics` por columna: `count`, `nullCount`, `uniqueCount`, `min` y `max`; `mean`, `median` y `stddev` aparecen SOLO en columnas numéricas.

Guía de lectura: los tipos deciden qué verbos cuadran (fechas → filtro por rango; categorías → `aggregate` con `groupBy`); `nullCount` marca la cobertura; un `uniqueCount` alto advierte cuántos grupos produciría un `groupBy`; `min`/`max` acotan el rango real de los datos. Los nombres de columna se copian del `schema`, nunca se inventan.

## 3. read_reference — filas en orden

Devuelve filas en el orden original: `limit` por defecto 10, tope 100; `offset` pagina más allá de las primeras filas sin re-derivar nada.

## 4. Las cuatro herramientas de derivación (esquemas planos, sin unión)

- **filter_reference:** `conditions` (al menos una: `field`, `operator`, `value`). Operadores válidos: eq, ne, gt, gte, lt, lte, in, notIn, contains, startsWith, endsWith. Derivación completa, sin tope de filas. Ejemplo: `filter_reference({ referenceId: "orders", conditions: [{ field: "region", operator: "eq", value: "south" }] })`.
- **aggregate_reference:** produce UNA fila por grupo (un agregado, no datos crudos): `aggregations` obligatorio (`field: "*"` solo bajo `count`), `groupBy` y `orderBy` opcionales, `limit` como tope de salida ≤ 1000. Ejemplo: `aggregate_reference({ referenceId: "orders", groupBy: ["region"], aggregations: { revenue: { fn: "sum", field: "amount" } } })`.
- **join_reference:** cruza dos referencias: `rightReferenceId`, `joinType` (inner/left/right/full), `on` (pares `leftField`/`rightField`). Sin tope de filas. Ejemplo: `join_reference({ referenceId: "orders", rightReferenceId: "customers", joinType: "inner", on: [{ leftField: "order_id", rightField: "order_id" }] })`.
- **sample_reference:** `size` selección ≤ 10000 — SOLO define cuántas filas se eligen de la referencia, no lo que la herramienta entrega; con `method` (random/first/last — `last` para la cola) y `seed` opcional. Ejemplo: `sample_reference({ referenceId: "orders", size: 5, method: "random", seed: 7 })`.
- **Lo que DEVUELVEN SIEMPRE:** `{operation, reference, sample}` = un id nuevo y una vista previa de ≤ 10 filas; nunca entrega las 10000 filas del sample ni todas las filas de un join. Para ver más de la derivada usa `read_reference` u opera encima la siguiente derivación.
- Sin `seed`, invocaciones idénticas colapsan en la MISMA referencia; con `seed` distinto se deriva otra referencia. Repetir la misma derivación no cuesta nada nuevo.
- Otro corte sobre datos ya derivados se hace encadenando la herramienta de derivación sobre la derivada existente, no repitiendo `get_kpi` con el mismo KPI.

## 5. Entregar la evidencia

- Toda cifra lleva el `rowCount` que la sostiene y el KPI (o la cadena de operaciones) que la produjo.
- Para graficar, el paso se traspasa a la skill `/analysis/plotting/`; el gráfico lee la referencia completa hasta **5000 filas** — por encima, `filter` o `aggregate` primero y se grafica la derivada.

## 6. Errores frecuentes

- Operar sin `describe_reference`: el campo mal escrito solo se ve en el mensaje del motor o en un resultado vacío — copia los nombres del `schema` literales.
- Esperarse a recibir todas las filas del `sample` o del `join`: la herramienta entrega el id y la vista previa; la referencia derivada es la portadora de los datos.
- `groupBy` sobre una columna de `uniqueCount` alto: revisa la estadística antes, o acota con `filter` o `limit`.
