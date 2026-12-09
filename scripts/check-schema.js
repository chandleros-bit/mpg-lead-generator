// Fails when the live database is missing anything supabase/schema.sql
// declares: npm run check-schema
//
// schema.sql is applied by hand in the Supabase SQL editor, so shipping a
// commit that adds a table is two steps and the second one is easy to skip.
// That is how `saved_views` reached production as a 404 on the lead list.
// Run this after any change to schema.sql, and before a deploy that needs
// one.
//
// Needs SUPABASE_URL and SUPABASE_SERVICE_KEY in the environment — the same
// pair the deployed functions use, and the service role key specifically:
// Supabase answers the schema endpoint for no other key. With neither set
// there is nothing to check, so the script says so and exits 0 rather than
// failing a machine that was never given the keys.
import { readFileSync } from "node:fs";
import { dbConfig } from "../lib/db.js";
import { parseSchema, liveSchema, diffSchema, describeFindings } from "../lib/schema.js";

// PostgREST serves its OpenAPI document at the REST root. It describes what
// the app can actually reach, which is the thing that matters: a table in
// Postgres but missing from the schema cache 404s the same as one that was
// never created.
async function fetchSpec(db) {
  let resp;
  try {
    resp = await fetch(`${db.url}/rest/v1/`, {
      headers: { apikey: db.key, Authorization: `Bearer ${db.key}` },
    });
  } catch (e) {
    console.error(`Database not responding: ${e.message}`);
    return null;
  }
  if (!resp.ok) {
    console.error(`Could not read the database schema: ${resp.status} ${await resp.text()}`);
    return null;
  }
  return resp.json();
}

// Exits by setting process.exitCode and returning, never process.exit():
// killing the process while a fetch is still unwinding trips a libuv
// assertion on Windows, which turns a clean failure into a crash.
async function main() {
  const file = new URL("../supabase/schema.sql", import.meta.url);
  const expected = parseSchema(readFileSync(file, "utf8"));

  const db = dbConfig();
  if (!db) {
    console.log("SUPABASE_URL / SUPABASE_SERVICE_KEY not set — nothing to check against. Skipped.");
    return 0;
  }

  const spec = await fetchSpec(db);
  if (!spec) return 2;

  const findings = diffSchema(expected, liveSchema(spec));
  if (findings.length === 0) {
    console.log(`Live schema matches supabase/schema.sql (${[...expected.tables.keys()].join(", ")}).`);
    return 0;
  }

  console.error("The live database is behind supabase/schema.sql:\n");
  for (const line of describeFindings(findings)) console.error(`  ${line}`);
  console.error(
    "\nPaste supabase/schema.sql into the Supabase SQL editor and run it. Every\n" +
    "statement checks before it creates, so running the whole file is safe.\n" +
    "A column added to an existing table also needs its own `alter table ... add\n" +
    "column if not exists` line in the file, or the paste will not create it."
  );
  return 1;
}

process.exitCode = await main();
