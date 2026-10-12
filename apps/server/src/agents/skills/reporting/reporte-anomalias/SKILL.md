---
name: reporte-anomalias
description: >
  Procedimiento para redactar alertas de anomalías a partir de análisis y
  evaluaciones ya producidos. Se activa cuando se detecta una desviación que
  requiere atención.
version: 0.1.0
idioma: es
entradas:
  obligatorias:
    - anomalia_detectada
    - analisis
  opcionales:
    - evaluacion
salidas:
  - reporte_markdown
---

# Reporte de Anomalías

## 1. Cuándo usar / no usar

**Usar cuando:**
- Se detectó una desviación relevante.
- Hay análisis que la respaldan.

**No usar cuando:**
- La desviación no tiene evidencia.
- El objetivo es un resumen periódico (usar `reporte-ejecutivo`).

## 2. Entradas

- **Obligatorias:** anomalía detectada, análisis.
- **Opcionales:** evaluación (de `decision-support`).

## 3. Precondiciones

- Evidencia cuantitativa de la anomalía.
- Definiciones de KPI tomadas del catálogo.

## 4. Contexto de conocimiento (RAG)

El agente debe poder recuperar objetivos y prioridades para contextualizar el impacto.

## 5. Estructura obligatoria

1. **Anomalía:** qué comportamiento inusual se detectó.
2. **Impacto:** qué consecuencias podría tener para el negocio.
3. **Evidencia:** qué datos respaldan la detección.
4. **Posible causa:** qué explicaciones podrían justificar el comportamiento.
5. **Recomendación:** qué acción convendría evaluar o ejecutar.

## 6. Reglas de decisión

- La "posible causa" se redacta como hipótesis, nunca como hecho.
- Si no hay evidencia suficiente para la causa, se declara explícitamente.
- Si la recomendación depende de validación, se marca como condicionada.
- Si la anomalía no es concluyente, se indica.

## 7. Contrato de salida

Markdown con las cinco secciones en ese orden. Cada sección con evidencia o declaración de ausencia.

## 8. Validación

- La anomalía debe estar respaldada por datos.
- La causa debe estar marcada como hipótesis si no hay evidencia.
- La recomendación debe ser proporcional.

## 9. Restricciones

- No presentar coincidencias como causalidad.
- No inventar cifras ni causas.
- No ocultar limitaciones.
- No prometer resultados.

## 10. Manejo de errores y vacíos

- Sin evidencia de anomalía → no generar alerta.
- Sin causa identificable → declararlo.
- Sin recomendación clara → proponer validación.

## 11. Dependencias y handoff

- **Recibe:** análisis y evaluaciones del orquestador.
- **Entrega:** alerta Markdown al orquestador o al usuario.
