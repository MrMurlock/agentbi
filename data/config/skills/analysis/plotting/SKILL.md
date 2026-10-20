---
name: plotting
description: >
  Procedimiento para diseñar gráficos a partir de datos ya resueltos por el
  agente. Se activa cuando un análisis necesita visualizarse: series temporales,
  comparaciones entre categorías, distribuciones o relaciones entre campos.
  Se apoya en la herramienta create_plot del sistema, que inyecta los datos y
  escribe el SVG. No se activa para calcular cifras ni para redactar informes.
version: 0.2.0
idioma: es
entradas:
  obligatorias:
    - referenceId
    - spec
  opcionales:
    - title
salidas:
  - grafico_svg
---

# Plotting

## 1. El contrato de datos

- La herramienta inyecta los datos: el spec **NO lleva bloque `data`**.
- Los nombres de los campos vienen de `describe_reference` (o del sample de `get_kpi` o de una herramienta de derivación): cópialos exactamente (mayúsculas y guiones incluidos).
- Solo se grafica una referencia con **≤ 5000 filas**; una serie mayor se filtra o agrega con `filter_reference`/`aggregate_reference` antes de graficar.
- Si el KPI detrás de la referencia declara un `visualizationType` (visible en `list_kpis`), es una SUGERENCIA, no una orden: elige el `mark` por la forma real de los datos y la pregunta (sección 2) y declara por qué si lo cambias. Como punto de partida por defecto: `line`/`area` → `line`; `bar`/`grouped_bar`/`stacked_bar` → `bar`; `pie`/`donut` → `arc`; `histogram`/`scatter`/`heatmap` → la receta equivalente de la sección 4; `card`, `table`, `gauge`, `treemap`, `waterfall` no se grafican con estas recetas — responde con la cifra o la tabla en su lugar.
- `title?` entra al spec como el título del gráfico: Vega-Lite lo renderiza sobre la figura. No afecta el id ni los datos; inclúyelo siempre con significado, para que un gráfico vacío al menos esté rotulado.

## 2. Elegir el gráfico: la forma de los datos y la pregunta deciden, no la costumbre

- Serie temporal (una fecha en x, período tras período) → **`line`**: la tendencia se lee en la línea, no en la altura de barras.
- Categorías comparables o rankeadas → **`bar`**; horizontal cuando las etiquetas son largas (nominal en `y`).
- Distribución de un valor → **histograma** (receta de la sección 4).
- Dos columnas numéricas sin dimensión temporal → **`point`** (dispersión): la pregunta es la relación entre los dos campos.
- Proporción del total con pocas partes (≤ 5) → **`arc`**, con moderación.
- Composición por categoría además de la magnitud → **`bar` apilado**, también con moderación.

## 3. Anatomía mínima del spec

```yaml
mark: <tipo>
encoding:
  <canal>: { field: <nombre del campo>, type: <nominal | quantitative | temporal> }
```

Canales principales: `x`, `y`, `color`, `column/row`. Sin `data`, sin `$schema`.

## 4. Recetas

```yaml
mark: bar
encoding: { x: { field: tienda, type: nominal }, y: { field: total, type: quantitative } }   # barras (categorías)
mark: bar
encoding: { y: { field: tienda, type: nominal }, x: { field: total, type: quantitative } }   # barras horizontales
mark: line
encoding: { x: { field: periodo, type: temporal }, y: { field: importe, type: quantitative } }   # líneas
mark: point
encoding: { x: { field: precio, type: quantitative }, y: { field: unidades, type: quantitative } }   # dispersión
mark: bar
encoding: { x: { field: demora, type: quantitative, bin: true }, y: { aggregate: count, type: quantitative } }   # histograma
mark: bar
encoding: { x: { field: mes, type: nominal }, y: { field: total, type: quantitative }, color: { field: region, type: nominal } }   # barras apiladas
```

## 5. Invocación

`create_plot({ referenceId: "<id>", spec: <object>, title?: "<texto>" })` → devuelve `{ id, path }`.
La habilidad fija este contrato deliberadamente: create_plot es una herramienta de la aplicación, y esta skill enseña cómo invocarla.
El `id` devuelto es un token de traspaso: repórtalo siempre junto al título del gráfico (el orquestador lo reenvía al reporte como plot:<id> y nunca lo expone como código suelto al usuario).

## 6. Modos de falla frecuentes

- Valor de enumeración inválido (p. ej. `mark: "barras"`) → este SÍ falla la compilación: usa valores Vega-Lite válidos (`bar`, `line`, `point`, `area`, `rule`).
- Campo inexistente o mal escrito → **NO falla la compilación**: Vega-Lite renderiza un gráfico VACÍO o sin significado y no reporta ningún error. Antes de llamar, verifica cada `field` contra `describe_reference` y cópialos exactos.
- Encoding requerido ausente (un `bar` necesita `x` y `y`) → tampoco falla: el gráfico sale en blanco. Revisa la anatomía mínima antes de invocar.
- Un gráfico en blanco casi nunca es "sin datos": es un `field` mal escrito o un encoding faltante, y el error callado solo se ve en la figura. El `title` rotula la figura para que el caso vacío sea detectable.
- Referencia sobre el tope de filas → agrega o filtra con `aggregate_reference`/`filter_reference` y grafica la referencia derivada.
