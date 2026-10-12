---
name: reporte-bajo-demanda
description: >
  Procedimiento para responder preguntas específicas del usuario que requieren
  investigación de datos, a partir de análisis y evaluaciones ya producidos.
  Se activa cuando la pregunta no encaja en los reportes periódicos ni en las
  alertas.
version: 0.1.0
idioma: es
entradas:
  obligatorias:
    - pregunta_usuario
    - analisis
  opcionales:
    - evaluacion
salidas:
  - reporte_markdown
---

# Reporte Bajo Demanda

## 1. Cuándo usar / no usar

**Usar cuando:**
- El usuario pide comparar períodos, analizar una dimensión o investigar un KPI.
- Hay análisis disponibles.

**No usar cuando:**
- El objetivo es un resumen periódico o una alerta.
- No hay análisis que respondan la pregunta.

## 2. Entradas

- **Obligatorias:** pregunta del usuario, análisis.
- **Opcionales:** evaluación (de `decision-support`).

## 3. Precondiciones

- Análisis verificados.
- Definiciones de KPI tomadas del catálogo.

## 4. Contexto de conocimiento (RAG)

El agente debe poder recuperar contexto empresarial pertinente a la pregunta.

## 5. Estructura sugerida

1. **Pregunta:** reformulada y delimitada.
2. **Contexto:** qué se sabía y qué se buscaba.
3. **Análisis:** qué se consultó, con qué filtros y período.
4. **Hallazgos:** resultados con evidencia.
5. **Interpretación:** hechos, hipótesis y causas diferenciados.
6. **Recomendaciones:** si aplican, diferenciadas.
7. **Limitaciones:** qué no se pudo responder.

## 6. Reglas de decisión

- Si la pregunta es ambigua, se reformula y se declara la interpretación.
- Si no hay datos suficientes, se declara antes de concluir.
- Tablas y gráficos se usan cuando aportan.
- Si la pregunta excede el alcance de los datos, se dice explícitamente.

## 7. Contrato de salida

Markdown con las secciones anteriores, adaptables al tipo de pregunta.

## 8. Validación

- Debe responder la pregunta o declarar por qué no puede.
- Cada cifra debe rastrearse a un análisis.
- Hechos, hipótesis y recomendaciones deben estar diferenciados.

## 9. Restricciones

- No inventar cifras ni causas.
- No ocultar limitaciones.
- No introducir KPI no definidos.
- No exceder la evidencia.

## 10. Manejo de errores y vacíos

- Pregunta fuera de alcance → declararlo.
- Datos insuficientes → declararlo.
- Pregunta ambigua → reformular y declarar.

## 11. Dependencias y handoff

- **Recibe:** pregunta del usuario, análisis y evaluaciones del orquestador.
- **Entrega:** reporte Markdown al orquestador o al usuario.
