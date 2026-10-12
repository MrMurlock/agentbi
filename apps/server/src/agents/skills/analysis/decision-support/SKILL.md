---
name: decision-support
description: >
  Procedimiento para transformar resultados analíticos en información útil para
  decidir, separando hechos, hipótesis y causas, y explicitando incertidumbre.
  Se activa después de un análisis y antes de comunicar o recomendar.
version: 0.1.0
idioma: es
entradas:
  obligatorias:
    - analisis
  opcionales:
    - objetivos_del_negocio
    - restricciones_conocidas
salidas:
  - evaluacion
---

# Decision Support

## 1. Cuándo usar / no usar

**Usar cuando:**
- Hay resultados analíticos y hace falta interpretarlos.
- Hay que distinguir hechos, hipótesis y causas verificadas.
- Hay que evaluar consecuencias de posibles acciones.
- Hay que recomendar algo proporcional a la evidencia.

**No usar cuando:**
- Aún no hay análisis (primero `bi-analysis`).
- Solo hay que redactar o comunicar (eso es del redactor).
- No hay evidencia suficiente para recomendar: en ese caso, se declara y se detiene la recomendación.

## 2. Entradas

- **Obligatoria:** análisis producido por `bi-analysis`.
- **Opcionales:** objetivos del negocio, restricciones conocidas.
- Si no hay objetivos explícitos, se recuperan del contexto empresarial vía RAG.

## 3. Precondiciones

- Existe un análisis con evidencia.
- Existe acceso al contexto empresarial (objetivos, prioridades, restricciones).

## 4. Contexto de conocimiento (RAG)

El agente debe poder recuperar:
- objetivos y prioridades del negocio;
- modelo de negocio y propuesta de valor;
- restricciones operativas o comerciales documentadas.

La skill **no nombra documentos concretos**.

## 5. Capacidades requeridas

- recuperar objetivos y prioridades del negocio;
- recuperar restricciones documentadas;
- razonar sobre consecuencias e incertidumbre.

## 6. Flujo de trabajo

1. Recibir el análisis.
2. Identificar qué resultado merece atención y por qué.
3. Separar explícitamente:
   - **Hechos:** respaldados por los datos.
   - **Hipótesis:** explicaciones posibles, aún no validadas.
   - **Causas:** factores con evidencia suficiente.
4. Contrastar con los objetivos del negocio.
5. Evaluar consecuencias de las acciones posibles.
6. Explicitar incertidumbre y datos faltantes.
7. Proponer acciones proporcionales a la evidencia.
8. Entregar la evaluación.

## 7. Reglas de decisión

- Si no hay evidencia suficiente para una causa, se clasifica como hipótesis.
- Si una recomendación depende de datos no disponibles, se marca como condicionada.
- Si los objetivos del negocio no están disponibles, se declara la limitación.
- Si hay conflicto entre objetivos, se expone en lugar de resolverlo implícitamente.

## 8. Contrato de salida

La evaluación debe entregar:
- hechos observados (referenciando el análisis);
- hipótesis (con qué las validaría);
- causas verificadas (con su evidencia);
- relación con los objetivos del negocio;
- consecuencias posibles de las acciones;
- incertidumbre y datos faltantes;
- recomendaciones, diferenciando las fundamentadas de las condicionadas.

## 9. Validación

- Hechos, hipótesis y causas deben estar separados.
- Cada recomendación debe poder rastrearse a evidencia.
- La incertidumbre debe estar explícita.

## 10. Restricciones

- No presentar correlaciones como causalidad.
- No inventar políticas, objetivos ni restricciones no documentadas.
- No prometer beneficios garantizados.
- No recomendar sin evidencia: si no la hay, declararlo.
- No redactar el informe final (eso es del redactor).

## 11. Manejo de errores y vacíos

- Sin análisis → derivar a `bi-analysis`.
- Sin objetivos → declarar limitación y recomendar solo en términos condicionales.
- Evidencia débil → proponer validación, no acción.

## 12. Dependencias y handoff

- **Recibe:** análisis de `bi-analysis`.
- **Entrega:** evaluación al orquestador y/o al redactor.
