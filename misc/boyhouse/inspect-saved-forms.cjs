"use strict";

const { execFileSync } = require("node:child_process");

// Node and the native server link separate SQLite libraries. Open the
// observer in another process so their POSIX locks remain independent.
function readSavedForms(filename, keys) {
  const stdout = execFileSync(process.execPath,
    ["--no-warnings", __filename, filename, ...keys],
    {encoding:"utf8", maxBuffer:32 * 1024 * 1024, timeout:10000});
  return new Map(JSON.parse(stdout));
}

if (require.main === module) {
  const { DatabaseSync } = require("node:sqlite");
  const [filename, ...keys] = process.argv.slice(2);
  const db = new DatabaseSync(filename, {readOnly:true});
  try {
    const placeholders = keys.map(() => "?").join(",");
    const rows = db.prepare(
      `SELECT form_desc, body FROM change_forms WHERE form_desc IN (${placeholders})`
    ).all(...keys);
    process.stdout.write(JSON.stringify(rows.map(row => [row.form_desc, JSON.parse(row.body)])));
  } finally {
    db.close();
  }
}

module.exports = { readSavedForms };
