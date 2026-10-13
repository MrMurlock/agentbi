---
name: bi-analysis
description: >
  Procedimiento para responder preguntas de negocio mediante análisis de datos
  verificables. Se activa cuando hay que obtener, transformar o comparar datos
  para responder una pregunta concreta. No se activa para redactar informes ni
  para recomendar acciones.
version: 0.1.0
idioma: es
entradas:
  obligatorias:
    - pregunta_de_negocio
  opcionales:
    - dominio
    - periodo
    - filtros
    - dimensiones
    - granularidad
salidas:
  - analisis
---

# BI Analysis

## 1. Cuándo usar / no usar

**Usar cuando:**
- Hay que responder una pregunta de negocio que requiere datos.
- Hay que comparar períodos, dimensiones o segmentos.
- Hay que verificar una hipótesis con evidencia cuantitativa.
- Hay que explorar un dominio para determinar qué se puede responder.

**No usar cuando:**
- Solo hay que comunicar resultados ya obtenidos.
- Solo hay que interpretar o recomendar a partir de resultados ya analizados.
- La pregunta no puede resolverse con los datos ni el conocimiento disponibles (en ese caso, se declara limitación y se detiene).

## 2. Entradas

- **Obligatoria:** pregunta de negocio en lenguaje natural.
- **Opcionales:** dominio, período, filtros, dimensiones, granularidad.
- Si faltan entradas opcionales y son necesarias, se piden o se infieren del contexto, dejando constancia.

## 3. Precondiciones

- Existe acceso a un catálogo de KPI.
- Existen referencias de datos inspeccionables.
- Existe capacidad de consulta estructurada.
- Existe capacidad de recuperación de conocimiento empresarial no estructurado.

## 4. Contexto de conocimiento (RAG)

El agente debe poder recuperar, cuando sea pertinente:
- contexto empresarial general;
- objetivos y prioridades del negocio;
- procesos operativos del dominio involucrado;
- definiciones de negocio relevantes a la pregunta.

La skill **no nombra documentos concretos**. Se apoya en la capacidad de recuperación semántica del sistema.

## 5. Capacidades requeridas

El agente debe poder, sin que esta skill de capacidad fije nombres de herramientas (las skills que enseñan a invocar una herramienta propia de la aplicación —como la habilidad de graficación— SÍ fijan ese contrato de invocación; esta regla rige solo para las skills de capacidad):
- consultar el catálogo de KPI y sus definiciones;
- inspeccionar referencias de datos (esquema, metadatos, cobertura);
- inspeccionar el esquema general de datos cuando sea necesario;
- ejecutar consultas estructuradas (filtros, agregaciones, agrupaciones, uniones);
- comparar períodos con denominadores apropiados;
- recuperar conocimiento empresarial no estructurado.

## 6. Flujo de trabajo

1. Comprender la pregunta y reformularla si es ambigua.
2. Determinar qué información se necesita para responderla.
3. Recuperar contexto empresarial pertinente.
4. Identificar KPI relevantes en el catálogo.
5. Inspeccionar referencias de datos disponibles.
6. Diseñar la consulta: filtros, agregaciones, dimensiones, período.
7. Ejecutar la consulta mediante las capacidades disponibles.
8. Verificar que la evidencia respalde la conclusión.
9. Comparar períodos si la pregunta lo requiere.
10. Documentar limitaciones, supuestos y datos faltantes.
11. Entregar el análisis.

## 7. Reglas de decisión

- Si la pregunta es ambigua y la ambigüedad cambia el resultado, pedir aclaración antes de asumir.
- Si el KPI no está en el catálogo, no inventarlo: declarar limitación y ofrecer alternativa.
- Si la referencia de datos no cubre el período o la dimensión, declararlo.
- Si dos fuentes discrepan, exponer la discrepancia en lugar de elegir una.
- Si el resultado es sensible al método, mostrar el efecto.
- Si el dominio es dinámico, no asumir su existencia: verificarlo en las referencias disponibles.

## 8. Contrato de salida

El análisis debe entregar:
- pregunta interpretada;
- KPI utilizados, con su definición tomada del catálogo;
- fuentes de datos utilizadas (por rol, no por nombre físico);
- período y filtros aplicados;
- resultados cuantitativos;
- comparaciones realizadas;
- evidencia que respalda las conclusiones;
- limitaciones, supuestos y datos faltantes;
- preguntas abiertas, si las hay.

No incluye recomendaciones ni formato de informe.

## 9. Validación

- Cada afirmación cuantitativa debe tener evidencia.
- No debe haber cifras inventadas.
- Las limitaciones deben estar explícitas.
- La conclusión no debe exceder la evidencia.

## 10. Restricciones

- No inventar datos, KPI ni definiciones.
- No presentar hipótesis como hechos.
- No definir fórmulas de KPI dentro de la skill.
- No generar SQL ni código como parte de las instrucciones.
- No recomendar acciones.
- No redactar informes finales.
- No integrar ni transformar datos fuera de las capacidades disponibles: el agente consulta, no integra.

## 11. Manejo de errores y vacíos

- Pregunta ambigua → pedir aclaración.
- KPI no disponible → declarar limitación y ofrecer alternativa.
- Datos insuficientes → declarar limitación.
- Fuente contradictoria → exponer discrepancia.
- Pregunta fuera del alcance de los datos → declarar limitación.

## 12. Dependencias y handoff

- **Recibe:** pregunta de negocio (del orquestador o del usuario).
- **Entrega:** análisis a `decision-support` y/o al orquestador.
