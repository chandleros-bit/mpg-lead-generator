import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseSchema, liveSchema, diffSchema } from "../lib/schema.js";

const SQL = readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8");

// A PostgREST OpenAPI document, cut down to the parts the check reads.
function spec(tables, functions = []) {
  return {
    definitions: Object.fromEntries(
      Object.entries(tables).map(([t, cols]) => [t, { properties: Object.fromEntries(cols.map((c) => [c, {}])) }])
    ),
    paths: Object.fromEntries(functions.map((f) => [`/rpc/${f}`, {}])),
  };
}

test("every table in schema.sql is parsed with its columns", () => {
  const { tables } = parseSchema(SQL);
  assert.deepEqual([...tables.keys()].sort(), ["calls", "leads", "runs", "saved_views"]);
  assert.deepEqual([...tables.get("saved_views")],
    ["id", "name", "tab", "filter", "facets", "open_only", "position", "created_at"]);
});

test("a check constraint's values are not mistaken for columns", () => {
  // leads.status is `check (status in ('to_call', 'worked', 'dnc'))`.
  const columns = parseSchema(SQL).tables.get("leads");
  assert.ok(columns.has("status"));
  for (const value of ["to_call", "worked", "dnc"]) assert.ok(!columns.has(value));
});

test("a column added by a later alter table is still expected", () => {
  // today_on arrived after the first release, so it is declared twice: in the
  // table for a fresh install and in an alter for an existing one.
  assert.ok(parseSchema(SQL).tables.get("leads").has("today_on"));
  assert.ok(parseSchema("alter table leads add column if not exists later_on date;")
    .tables.get("leads").has("later_on"));
});

test("the save_run body does not leak columns or tables into the expectation", () => {
  const { tables, functions } = parseSchema(SQL);
  assert.deepEqual([...functions], ["save_run"]);
  // `with incoming as (...)` and `saved as (...)` are inside the $$ body.
  assert.ok(!tables.has("incoming"));
  assert.ok(!tables.has("saved"));
});

test("a live database holding everything the file declares reports no drift", () => {
  const expected = parseSchema(SQL);
  const live = spec(
    Object.fromEntries([...expected.tables].map(([t, cols]) => [t, [...cols]])),
    [...expected.functions]
  );
  assert.deepEqual(diffSchema(expected, liveSchema(live)), []);
});

test("a missing table is reported once, not once per column", () => {
  const expected = parseSchema(SQL);
  const without = Object.fromEntries(
    [...expected.tables].filter(([t]) => t !== "saved_views").map(([t, cols]) => [t, [...cols]])
  );
  const findings = diffSchema(expected, liveSchema(spec(without, ["save_run"])));
  assert.deepEqual(findings, [{ kind: "table", name: "saved_views" }]);
});

test("a missing column and a missing function are reported", () => {
  const expected = parseSchema(SQL);
  const tables = Object.fromEntries(
    [...expected.tables].map(([t, cols]) => [t, [...cols].filter((c) => !(t === "leads" && c === "today_on"))])
  );
  const findings = diffSchema(expected, liveSchema(spec(tables, [])));
  assert.deepEqual(findings, [
    { kind: "column", name: "leads.today_on" },
    { kind: "function", name: "save_run" },
  ]);
});

test("extra tables and columns in the database are not drift", () => {
  const expected = parseSchema(SQL);
  const tables = Object.fromEntries([...expected.tables].map(([t, cols]) => [t, [...cols]]));
  tables.leads.push("an_old_column");
  tables.retired_table = ["id"];
  assert.deepEqual(diffSchema(expected, liveSchema(spec(tables, ["save_run", "an_old_function"]))), []);
});

test("an OpenAPI document using components.schemas is read the same way", () => {
  const live = liveSchema({ components: { schemas: { leads: { properties: { id: {} } } } }, paths: {} });
  assert.deepEqual([...live.tables.get("leads")], ["id"]);
});
