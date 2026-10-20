# Runbook de despliegue de AgentBI (compose de producción)

Despliegue same-origin: una imagen con el servidor API + SPA, servida bajo `/`, orquestada por `docker-compose.deploy.yml` (servicios `app`, `postgres`, `chroma`, `ollama`). La `docker-compose.yml` dev queda intacta para infraestructura local: **todo comando compose de este runbook lleva `-f docker-compose.deploy.yml`** — un `docker compose ...` sin el flag apunta silenciosamente a la stack dev.

Las claves de entorno se cubren en la tabla por perfil del [README, §Configuración](../README.md#configuración). El despliegue necesita: `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` (provisionan el servicio postgres), `DATABASE_URL` con host `postgres` (`postgresql://<user>:<password>@postgres:5432/<db>?schema=public`), `AGENTBI_API_TOKEN`, ambas claves LLM (`OPENCODE_API_KEY` + `GOOGLE_API_KEY`), y las claves de rutas cwd-relativas y de configuración del contenedor. La compose inyecta ella misma `CHROMA_HOST: chroma` y `OLLAMA_BASE_URL: http://ollama:11434` — no las redefina en `.env-deploy` y no las apunte a la stack dev.

## Bootstrap (una vez, en el host de despliegue)

```bash
git clone <repo> && cd AgentBIv4
mkdir -p ./data/duckdb ./data/import ./data/assets
cp .example_env .env-deploy && $EDITOR .env-deploy
```

- La capa métrica viaja TRACKED en el repo (`data/config/kpis/` con `conf.yaml` una carpeta arriba); el árbol entero `./data` se BIND al contenedor en `/app/data` — no se copia ni se cocina nada en la imagen.
- `conf.yaml` ya trae sus rutas de estado cwd-relativas (`reports: { path: "../../data/assets/reports" }`, `plots: { path: "../../data/assets/plots" }`) y las claves de rutas de `.env-deploy` usan los mismos valores cwd-relativos: con WORKDIR `/app/apps/server` todas resuelven dentro del mount `/app/data`, sin ediciones por host. El arranque loguea la línea `Metric layer root:` — confirme que nombra `/app/data/config/kpis`.
- El contexto de build lo poda el `.dockerignore` (no lleva `.env*` ni el árbol mutable `data/`); no se requiere `docker login` para los pines públicos (`oven/bun:1.4.3-debian`, `postgres:18.3`, `chromadb/chroma:1.0.0`, `ollama/ollama:0.40.3`).
- Alinear la propiedad del ÚNICO bind mount (el usuario del contenedor es uid 1000):

```bash
chown -R 1000:1000 ./data
```

## Primer despliegue

El esquema de Postgres se provisiona por migraciones Prisma ANTES del primer arranque (la app no migra al arrancar; `Session` no se autocrea). Levante primero postgres y corra `migrate deploy` dentro del contenedor (el CLI prisma es devDependency, el binario vive en `/app/apps/server/node_modules/.bin/prisma`):

```bash
docker compose -f docker-compose.deploy.yml up -d --build postgres

# opcional — estado de historial previo (`prisma` NO está en PATH; binario en contenedor):
docker compose -f docker-compose.deploy.yml run --rm app \
  /app/apps/server/node_modules/.bin/prisma migrate status

docker compose -f docker-compose.deploy.yml run --rm app bun --filter=server run db:migrate:prod
```

### Bases de datos existentes (baseline)

Si `migrate status` muestra tablas SIN historial aplicado (una base creada por `db push`, o sobre la que la app arrancó antes de cualquier paso de esquema), `db:migrate:prod` falla con `relation already exists` — haga baseline en su lugar con la carpeta que nombre `migrate status` (la init actual es `20261019030658_init_migration`):

```bash
docker compose -f docker-compose.deploy.yml run --rm app \
  /app/apps/server/node_modules/.bin/prisma migrate resolve --applied 20261019030658_init_migration
```

Confirme con `migrate status` (init aplicada, sin fila FAILED) — el siguiente `db:migrate:prod` es no-op. Para la Postgres dev del compose `db push` corra el mismo baseline antes del primer `db:migrate:dev` (desde `apps/server`, con `DATABASE_URL` exportado): no es destructivo y los datos dev sobreviven.

### Arranque y verificación

```bash
docker compose -f docker-compose.deploy.yml up -d app
docker compose -f docker-compose.deploy.yml exec ollama ollama pull embeddinggemma
curl http://localhost:3000/api/health          # → 200 {"status":"ok","postgres":"ok"} (sin token)
```

Ojo: `/api/health` es una sonda de vida solo-Postgres — un 200 NO prueba que el esquema esté migrado; la sesión REST es el chequeo de esquema.

## Imports de datos operativos

DuckDB admite un solo escritor: **la app detenida cada vez** (secuencia stop → import → start). Levante postgres y chroma para el latido del arranque de la capa de datos; los archivos de entrada viven bajo `./data/import` y las claves de rutas de `.env-deploy` ya apuntan ahí — sin overrides `-e`.

```bash
docker compose -f docker-compose.deploy.yml stop app
docker compose -f docker-compose.deploy.yml up -d postgres chroma

# datos operativos → DuckDB:
docker compose -f docker-compose.deploy.yml run --rm -T app bun --filter=server run db:ops:import

# company-context (RAG) → Chroma — requiere embeddinggemma ya pulleado:
docker compose -f docker-compose.deploy.yml run --rm -T app bun --filter=server run db:docs:import

docker compose -f docker-compose.deploy.yml up -d app
```

Una repetición del import de docs es la recuperación estándar: cada fuente se reemplaza por completo (`replaceSource: true`), así que editar un archivo no deja fragmentos obsoletos.

## Regeneración de la capa métrica

Detenga la app primero (DuckDB y Postgres con un solo escritor). Prerrequisito: el conjunto COMPLETO de claves por rol de conf en `.env-deploy` (`OPENCODE_API_KEY` + `GOOGLE_API_KEY` — el arranque construye los modelos de todos los roles antes de ramificar por entrada).

```bash
docker compose -f docker-compose.deploy.yml stop app
docker compose -f docker-compose.deploy.yml run --rm -T app bun run start -- --force-kpi-gen --cli < /dev/null
# (`--force-domain-gen` es la cascada completa, misma forma one-shot)
docker compose -f docker-compose.deploy.yml up -d app
```

La forma one-shot exitosa: comando que termina automáticamente — el `-T` desactiva el pseudo-TTY de compose y el `< /dev/null` le da al REPL reader un EOF inmediato → exit 0 — reproduce el proceso una y otra vez; sin ambos, el contenedor queda colgando en el REPL. Las líneas de stderr del one-shot son el acto de regeneración observable.

Una regeneración fallida deja el estado marcado (`generated.log` a la par de una capa vacía = fallo duro del arranque nombrando la recuperación): `--force-kpi-gen` la cubre repitiendo la regeneración.

## Degradación por caída de Postgres

Tras una caída o restart de postgres, el pool propio de la app cierra fail-loud: la ruta de health responde `503 {"status":"degraded","postgres":"<coarse class>"}` (`connection-refused` | `timeout` | `unreachable` | `unknown`); el mensaje pg completo queda del lado del servidor, en los logs del contenedor (stderr). Reinicie también la app:

```bash
docker compose -f docker-compose.deploy.yml restart app
```
