/**
 * Marca como INSTALADOS en todos los equipos de la Sala 1 (puestos 1 a 40) los 17 programas del tablero
 * «Disponibilidad de software · Sala 1».
 *
 *   Uso, desde webapp/ (por defecto solo MUESTRA lo que haría):
 *     node scripts/instalar-software-sala1.mjs
 *     node scripts/instalar-software-sala1.mjs --apply      <- aplica los cambios
 *
 * Es aditivo e idempotente: agrega las llaves que falten a `software`, las quita de `pending`, crea el
 * puesto si aún no tenía fila y no toca nombre, códigos, comentarios ni otros programas (p. ej. Siigo).
 * Escribe en la BD de producción (la de webapp/.env): lo corre una persona del equipo, no el agente.
 * Se puede borrar después de usarlo.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APPLY = process.argv.includes("--apply");
const ROOM = "sala1";
const SEATS = 40;
// Llaves de SOFTWARE en components/lab-room-preview.tsx (17 programas del tablero).
const KEYS = [
  "spss", "stata", "r", "anaconda",
  "powerbi", "tableau", "sap-lumira",
  "excel", "access", "ms-project", "world-office",
  "flexsim", "geodaspace", "gephi",
  "nvivo", "zotero", "mendeley",
];

const url = readFileSync(join(here, "..", ".env"), "utf8").match(/^DATABASE_URL="([^"]+)"/m)?.[1];
if (!url) {
  console.error("No encontré DATABASE_URL en webapp/.env");
  process.exit(1);
}

const { Pool, neonConfig } = await import("@neondatabase/serverless");
neonConfig.webSocketConstructor = (await import("ws")).default;

async function run() {
  const pool = new Pool({ connectionString: url });
  const client = await pool.connect();
  try {
    const rows = (
      await client.query(
        `SELECT number, software FROM "LabSeat" WHERE room = $1 AND "isProjector" = false AND number BETWEEN 1 AND $2`,
        [ROOM, SEATS],
      )
    ).rows;
    const byNumber = new Map(rows.map((r) => [r.number, r.software]));
    const missingRows = [];
    let toChange = 0;
    for (let n = 1; n <= SEATS; n++) {
      if (!byNumber.has(n)) missingRows.push(n);
      const have = byNumber.get(n) ?? [];
      if (KEYS.some((k) => !have.includes(k))) toChange++;
    }

    console.log(`Programas a marcar como instalados: ${KEYS.length}`);
    console.log(`Equipos de la Sala 1: ${SEATS}`);
    console.log(`  con fila en la BD: ${rows.length}; sin fila (se crearán): ${missingRows.length}`);
    console.log(`  equipos a los que les falta al menos un programa: ${toChange}`);

    if (!APPLY) {
      console.log("\nSimulación: no se cambió nada. Para aplicar, corre con --apply.");
      return;
    }

    await client.query("BEGIN");
    for (const n of missingRows) {
      await client.query(
        `INSERT INTO "LabSeat" (id, room, number, software, pending, "isProjector", "createdAt", "updatedAt")
         VALUES (gen_random_uuid()::text, $1, $2, '{}', '{}', false, now(), now())
         ON CONFLICT (room, number) DO NOTHING`,
        [ROOM, n],
      );
    }
    await client.query(
      `UPDATE "LabSeat" SET
         software = ARRAY(SELECT DISTINCT unnest(software || $3::text[])),
         pending = ARRAY(SELECT p FROM unnest(pending) AS p WHERE NOT (p = ANY($3::text[]))),
         "updatedAt" = now()
       WHERE room = $1 AND "isProjector" = false AND number BETWEEN 1 AND $2`,
      [ROOM, SEATS, KEYS],
    );
    await client.query("COMMIT");
    console.log(`\nListo: ${KEYS.length} programas marcados como instalados en los ${SEATS} equipos de la Sala 1.`);
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

for (let attempt = 1; attempt <= 4; attempt++) {
  try {
    if (attempt > 1) console.log(`Reintento ${attempt}…`);
    await run();
    process.exit(0);
  } catch (e) {
    console.log(`  falló: ${(e?.message || e).toString().split("\n")[0]}`);
    if (attempt < 4) await new Promise((r) => setTimeout(r, 4000));
  }
}
console.error("No se pudo completar tras 4 intentos. Reintenta o enciende WARP.");
process.exit(1);
