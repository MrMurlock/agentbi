---
name: reporte-ejecutivo
description: >
  Procedimiento para redactar reportes ejecutivos periódicos (diario, semanal,
  mensual, trimestral, semestral) a partir de análisis y evaluaciones ya
  producidos. Se activa cuando hay que resumir el estado del negocio en un
  intervalo definido.
version: 0.1.0
idioma: es
entradas:
  obligatorias:
    - periodo
    - analisis
  opcionales:
    - evaluacion
    - dominio
salidas:
  - reporte_markdown
---

# Reporte Ejecutivo

## 1. Cuándo usar / no usar

**Usar cuando:**
- Hay que resumir el estado del negocio en un intervalo definido.
- Hay análisis (y opcionalmente evaluaciones) ya producidos.

**No usar cuando:**
- El objetivo es una anomalía puntual (usar `reporte-anomalias`).
- El objetivo es responder una pregunta específica (usar `reporte-bajo-demanda`).
- No hay análisis verificados.

## 2. Entradas

- **Obligatorias:** período, análisis.
- **Opcionales:** evaluación (de `decision-support`), dominio.
- Si hay varios dominios, se consolidan sin mezclar sus métricas.

## 3. Precondiciones

- Análisis verificados y con evidencia.
- Definiciones de KPI tomadas del catálogo.

## 4. Contexto de conocimiento (RAG)

El agente debe poder recuperar objetivos y prioridades del negocio para enmarcar el resumen.

## 5. Flujo de trabajo

1. Determinar el alcance: período, dominios, audiencia.
2. Seleccionar los KPI clave del período.
3. Presentar comparaciones con períodos anteriores cuando corresponda.
4. Incorporar evidencia cuantitativa.
5. Señalar anomalías relevantes (si las hay) sin reemplazar al reporte de anomalías.
6. Diferenciar resultados observados, posibles causas y recomendaciones.
7. Cerrar con conclusiones y recomendaciones diferenciadas.

## 6. Estructura sugerida

1. **Encabezado:** período, alcance, fecha.
2. **Resumen ejecutivo:** 3–5 hallazgos principales.
3. **KPI clave:** tabla con valor, comparación y variación.
4. **Comparaciones:** evolución respecto a períodos anteriores.
5. **Anomalías relevantes:** referencia breve (detalle en su reporte).
6. **Conclusiones:** observadas vs. inferidas.
7. **Recomendaciones:** diferenciando las fundamentadas de las condicionadas.
8. **Limitaciones y datos faltantes.**

## 7. Reglas de decisión

- Si un KPI no está en el catálogo, no introducirlo.
- Si falta evidencia para una conclusión, no incluirla.
- Si hay dominios sin datos, declararlo.
- Tablas y gráficos se usan cuando aportan, no por defecto.
- Los ids de gráficos entregados (de `create_plot`) van SOLO en el campo `plots` de `write_report`: nunca dentro de `content` como enlaces ni rutas `<id>.svg` — la herramienta compone la sección de gráficos a partir de los ids.

## 8. Contrato de salida

Markdown con las secciones anteriores. Debe:
- ser coherente con el período y el alcance;
- contener evidencia para cada afirmación;
- diferenciar hechos, causas y recomendaciones;
- declarar limitaciones.

## 9. Validación

- Cada cifra debe rastrearse a un análisis.
- Conclusiones y recomendaciones deben estar diferenciadas.
- Limitaciones explícitas.

## 10. Restricciones

- No inventar cifras ni conclusiones.
- No ocultar limitaciones.
- No introducir KPI no definidos.
- No presentar recomendaciones como hechos.
- No exceder la evidencia.

## 11. Manejo de errores y vacíos

- Sin análisis → no generar el reporte; declarar limitación.
- Período sin datos → declararlo explícitamente.
- KPI sin comparación → mostrar solo el valor y marcarlo.

## 12. Dependencias y handoff

- **Recibe:** análisis y evaluaciones del orquestador.
- **Entrega:** reporte Markdown al orquestador o al usuario.
