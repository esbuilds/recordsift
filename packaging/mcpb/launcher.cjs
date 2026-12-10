// Entry point named in manifest.json. Plain CommonJS so it loads on any Node version and can explain itself
// before the bundle (which needs the built-in node:sqlite module) is imported.
// stdout carries the MCP protocol; everything here goes to stderr.
'use strict';

const parts = process.versions.node.split('.').map(Number);
const ok = parts[0] > 22 || (parts[0] === 22 && parts[1] >= 13);
if (!ok) {
  console.error(
    '[recordsift-mcp] This extension needs Node.js 22.13 or newer (it uses the built-in SQLite module). ' +
    'It was started with Node.js ' + process.versions.node + '. Update Claude Desktop, or install a current Node.js, then restart Claude Desktop.'
  );
  process.exit(1);
}

// Which runtime Claude Desktop chose (its built-in Node or one on the system) shows up in the extension's log.
console.error('[recordsift-mcp] starting on Node.js ' + process.versions.node + ' at ' + process.execPath);

import('./recordsift-mcp.mjs').catch(function (e) {
  console.error('[recordsift-mcp] failed to start: ' + (e && e.message ? e.message : String(e)));
  process.exit(1);
});
