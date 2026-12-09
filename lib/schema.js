// lib/schema.js
// Reads supabase/schema.sql and compares it against what the live database
// actually has, so a table that shipped in code but was never created is a
// failed check at the terminal instead of a 404 in the browser.
//
// There is no migration runner here: schema.sql is pasted into the Supabase
// SQL editor by hand (see its header). That is fine as long as something
// notices when the paste was forgotten — which is what this file is for.
//
// The live side is read from PostgREST's own OpenAPI document, served at the
// REST root, because that is the only database introspection the app's
// service role key gives us over HTTP. It describes exactly what the app can
// reach, which is the thing that matters: a table present in Postgres but not
// in PostgREST's schema cache still 404s.

// Column-list entries that declare a constraint rather than a column.
const CONSTRAINT_WORDS = new Set([
  "primary", "foreign", "unique", "check", "constraint", "exclude", "like",
]);

// Dollar-quoted function bodies hold SQL of their own (inserts into leads,
// a `with` clause naming every column). Parsing them would invent columns
// and tables that the schema never declares, so they come out first.
function stripFunctionBodies(sql) {
  return sql.replace(/\$\$[\s\S]*?\$\$/g, " ");
}

function stripLineComments(sql) {
  return sql.replace(/--[^\n]*/g, "");
}

// The text between `(` at `openIndex` and its matching `)`.
function parenBody(sql, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < sql.length; i++) {
    if (sql[i] === "(") depth++;
    else if (sql[i] === ")" && --depth === 0) return sql.slice(openIndex + 1, i);
  }
  return null;
}

// Split on commas that are not inside parentheses: a `check (status in ('a',
// 'b'))` is one entry, not three.
function splitTopLevel(body) {
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  return parts;
}

// { tables: Map<name, Set<column>>, functions: Set<name> }
export function parseSchema(sql) {
  const clean = stripLineComments(stripFunctionBodies(sql));
  const tables = new Map();

  const createTable = /create\s+table\s+(?:if\s+not\s+exists\s+)?([a-z_][a-z0-9_]*)\s*\(/gi;
  for (let m; (m = createTable.exec(clean)); ) {
    const openIndex = clean.indexOf("(", m.index + m[0].length - 1);
    const body = parenBody(clean, openIndex);
    if (body === null) continue;
    const columns = new Set();
    for (const entry of splitTopLevel(body)) {
      const first = entry.trim().split(/\s+/)[0] || "";
      const name = first.toLowerCase();
      if (!name || CONSTRAINT_WORDS.has(name)) continue;
      if (!/^[a-z_][a-z0-9_]*$/.test(name)) continue;
      columns.add(name);
    }
    tables.set(m[1].toLowerCase(), columns);
  }

  // `create table if not exists` does nothing to a table that already exists,
  // so a column added after the first release is also declared on its own.
  // Those lines are the only record of it for an existing install.
  const addColumn =
    /alter\s+table\s+([a-z_][a-z0-9_]*)\s+add\s+column\s+(?:if\s+not\s+exists\s+)?([a-z_][a-z0-9_]*)/gi;
  for (let m; (m = addColumn.exec(clean)); ) {
    const table = m[1].toLowerCase();
    if (!tables.has(table)) tables.set(table, new Set());
    tables.get(table).add(m[2].toLowerCase());
  }

  const functions = new Set();
  const createFunction = /create\s+(?:or\s+replace\s+)?function\s+([a-z_][a-z0-9_]*)\s*\(/gi;
  for (let m; (m = createFunction.exec(clean)); ) functions.add(m[1].toLowerCase());

  return { tables, functions };
}

// The same shape, read from a PostgREST OpenAPI document.
export function liveSchema(spec) {
  const definitions = spec?.definitions || spec?.components?.schemas || {};
  const tables = new Map();
  for (const [name, def] of Object.entries(definitions)) {
    tables.set(name.toLowerCase(), new Set(Object.keys(def?.properties || {}).map((c) => c.toLowerCase())));
  }
  const functions = new Set();
  for (const path of Object.keys(spec?.paths || {})) {
    const m = /^\/rpc\/([a-z_][a-z0-9_]*)$/i.exec(path);
    if (m) functions.add(m[1].toLowerCase());
  }
  return { tables, functions };
}

// What the file declares and the database does not have. Extra tables and
// columns in the database are not reported: the app never reads them, and a
// column left behind by an older release is not a fault worth failing on.
export function diffSchema(expected, live) {
  const findings = [];
  for (const [table, columns] of expected.tables) {
    const liveColumns = live.tables.get(table);
    if (!liveColumns) {
      findings.push({ kind: "table", name: table });
      continue;
    }
    for (const column of columns) {
      if (!liveColumns.has(column)) findings.push({ kind: "column", name: `${table}.${column}` });
    }
  }
  for (const fn of expected.functions) {
    if (!live.functions.has(fn)) findings.push({ kind: "function", name: fn });
  }
  return findings;
}

export function describeFindings(findings) {
  return findings.map((f) => `missing ${f.kind}: ${f.name}`);
}
