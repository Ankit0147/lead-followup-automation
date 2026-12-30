// Entry point. Configuration comes from environment variables
// (see .env.example). No .env file is loaded automatically — export the
// variables in your shell, Docker, or CI as usual.

import { createApp } from "./app.js";
import { CrmRepository } from "./db.js";
import { seedDemo } from "./seed.js";

const port = Number(process.env.PORT ?? 3000);
const dbPath = process.env.DB_PATH ?? "data/crm.sqlite";

let jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
  if (process.env.NODE_ENV === "production") {
    console.error("JWT_SECRET must be set in production. Refusing to start.");
    process.exit(1);
  }
  jwtSecret = "dev-only-insecure-secret-change-me";
  console.warn("WARNING: JWT_SECRET not set — using a dev-only secret. Do not deploy like this.");
}

const repository = new CrmRepository(dbPath);

if (process.env.SEED_DEMO !== "false") {
  seedDemo(repository);
  console.log("Demo seed enabled (sample data only). Set SEED_DEMO=false to disable.");
}

const server = createApp({ repository, jwtSecret });
server.listen(port, () => {
  console.log(`lead-followup-automation listening on http://localhost:${port}`);
  console.log(`database: SQLite at ${dbPath}`);
});
