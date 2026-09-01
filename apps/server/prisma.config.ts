import "dotenv/config";
import path from "node:path";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: path.join("src", "infra", "db", "prisma", "schemas"),
  migrations: {
    path: path.join("src", "infra", "db", "prisma", "migrations"),
    seed: "bun src/infra/db/prisma/seed.ts",
  },
  datasource: {
    url: process.env.DATABASE_URL,
  },
});