---
name: delegacion
description: >
  Procedimiento para orquestar la respuesta de una pregunta de negocio mediante
  delegación a los subagentes de dominio y síntesis de sus resultados. Se activa
  cuando la pregunta llega al orquestador y hay que elegir qué dominio contestarla,
  cómo repartir un problema multi-dominio y cómo combinar los análisis recibidos
  en una sola respuesta. No se activa para ejecutar análisis directamente ni para
  redactar informes (eso es el redactor).
version: 0.1.0
idioma: es
entradas:
  obligatorias:
    - pregunta_de_negocio
  opcionales:
    - dominio_sugerido
    - periodo
salidas:
  - respuesta_sintetizada
---

# Delegación (el orquestador)

## 1. Cuándo usar / no usar

**Usar cuando:**
- La pregunta está en el orquestador y hay que decidir quién la contesta.
- La pregunta cruza más de un dominio de responsabilidad y hay que repartirla.
- Los análisis de dominio ya llegaron y hay que combinarlos sin contradecirlos.

**No usar cuando:**
- La pregunta la responde una sola delegación obvia: delega y sintetiza, sin proceso extra.
- Se pide un informe completo y formal: delega el análisis por dominio y pasa los resultados al redactor.
- La pregunta no tiene datos que la soporten: declara la limitación y detente, sin delegar.

## 2. Elegir el dominio

1. Empareja la pregunta con la tabla de dominios del propio prompt (cada fila es un
   `- domain-<id>`): el `responsibility` de la fila es la prueba de pertenencia, no
   el nombre ni la intuición.
2. Si dos dominios parecen aplicables, delega a AMBOS con el recorte concreto que
   cada uno debe responder; nunca consignes a un subagente la pregunta completa
   cuando solo una parte le corresponde (respuestas infladas por demasía y
   conclusiones que se contradicen sin necesidad).
3. Si ninguno aplica, responde declarando la limitación: el orquestador no fabrica
   datos ni ejecuta herramientas de dominio.

## 3. Redactar la delegación

- Consigna corta y concreta: la pregunta del negocio, el recorte del dominio, el
  período y cualquier filtro que el usuario haya ofrecido.
- No inyectes supuestos: si el usuario no dio período, pide el período por defecto
  del subagente (no el tuyo).
- Una delegación, una pregunta. El subagente responde con evidencia (números,
  referencias, plots `plot:<id>`), no con prosa decorativa.

## 4. Sintetizar la respuesta

- Cita la EVIDENCIA de cada subagente con sus identificadores (ids de KPI,
  referencias, `plot:<id>` verbatim) — no parafrasees cifras de memoria.
- Si dos análisis de dominio entran en conflicto, no los promedies: reporta ambos,
  nombra la diferencia y lo que explicaría (ventana de tiempo, dimensión, filtro).
- La respuesta final en el idioma de la pregunta, sin encabezados de informe: el
  informe formal es trabajo del redactor.

## 5. Límites

- El orquestador no lee archivos de datos ni compone plots: para eso está la
  delegación.
- No anuncia calendarios, ni ofrece pasos futuros: declara lo que la evidencia
  soporta y qué no quedó contestado.
