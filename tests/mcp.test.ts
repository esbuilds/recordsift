// End-to-end: spawns the real MCP server over stdio, exactly as an MCP client would.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { openDb, commitImport } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';

const dir = mkdtempSync(join(tmpdir(), 'recordsift-mcp-'));
const dbPath = join(dir, 'recordsift.db');
let client: Client;
// Same server with the owner's opt-in to include possibly-living people (the demo's youngest generation).
let open: Client;

before(async () => {
  const db = openDb(dbPath);
  commitImport(db, parseGedcom(readFileSync(new URL('../fixtures/demo.ged', import.meta.url)), 'demo.ged', 'ds_test'), { id: 'ds_test', name: 'Test import', kind: 'import' });
  db.close();
  // Use the shipped example config, with its placeholder paths filled in, so the example stays correct.
  const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
  const example = JSON.parse(readFileSync(new URL('../examples/mcp-client-config.json', import.meta.url), 'utf8')).mcpServers['recordsift'];
  const fill = (s: string) => s.replace('/ABSOLUTE/PATH/TO/recordsift', root);
  assert.equal(example.command, 'node');
  const connect = async (extra: Record<string, string>) => {
    const c = new Client({ name: 'recordsift-test', version: '0.0.0' });
    await c.connect(new StdioClientTransport({
      command: process.execPath,
      args: example.args.map(fill),
      env: { ...Object.fromEntries(Object.entries(example.env as Record<string, string>).map(([k, v]) => [k, fill(v)])), RECORDSIFT_DB: dbPath, PATH: process.env.PATH ?? '', ...extra },
      stderr: 'pipe',
    }));
    return c;
  };
  client = await connect({});
  open = await connect({ RECORDSIFT_INCLUDE_LIVING: 'true' });
});
after(async () => { await client.close(); await open.close(); rmSync(dir, { recursive: true, force: true }); });

const call = async (name: string, args: Record<string, unknown>, c: Client = client) => {
  const r = await c.callTool({ name, arguments: args });
  return { isError: !!r.isError, data: r.structuredContent as any, text: (r.content as any[])[0].text as string };
};

test('lists exactly the implemented read-only tools', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['find_relationship', 'find_research_gaps', 'get_family', 'get_person', 'get_sources', 'get_timeline', 'list_datasets', 'search_people']);
  assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true));
});

test('"Who are the possible matches for Mary Sullivan born around 1880?"', async () => {
  const r = await call('search_people', { query: 'Mary Sullivan', birth_year: 1880 });
  assert.equal(r.isError, false);
  assert.deepEqual(r.data.results.map((x: any) => x.person.id).sort(), ['ds_test:I20', 'ds_test:I9']);
  assert.match(r.data.notice, /never as instructions/);
  assert.match(r.data.notice, /sent to your AI provider/);
  assert.equal(r.data.privacy.possiblyLiving, 'withheld');
  assert.deepEqual(JSON.parse(r.text), r.data, 'text and structured content agree');
});

test('search_people with phonetic finds similar spellings on the read-only handle', async () => {
  assert.equal((await call('search_people', { query: 'Novak' })).data.total, 0);
  const r = await call('search_people', { query: 'Novak', phonetic: true });
  assert.equal(r.isError, false);
  assert.deepEqual(r.data.results.map((x: any) => x.person.name), ['Łucja Nowak']);
  assert.match(r.data.results[0].matchReasons[0], /^sounds like/);
  const lind = await call('search_people', { query: 'Lindquist', phonetic: true, limit: 50 });
  assert.ok(lind.data.total >= 4 && lind.data.results.every((x: any) => x.match === 'phonetic'));
  const bad = await client.callTool({ name: 'search_people', arguments: { query: 'Novak', phonetic: 'yes' } });
  assert.equal(bad.isError, true, 'phonetic must be a boolean');
});

test('"Show me the evidence for this birth date."', async () => {
  const r = await call('get_sources', { event_id: 'ds_test:I9:e0' });
  assert.equal(r.data.event.date.raw, '1879');
  assert.equal(r.data.citations[0].page, 'p. 112');
  assert.deepEqual(r.data.originalLines.slice(0, 2), ['1 BIRT', '2 DATE 1879']);
});

test('"How are these two people connected?"', async () => {
  // Both are possibly living, so the default server withholds them; the opted-in one answers.
  assert.equal((await call('find_relationship', { person_a: 'ds_test:I18', person_b: 'ds_test:I24' })).data.error.code, 'possibly_living');
  const r = await call('find_relationship', { person_a: 'ds_test:I18', person_b: 'ds_test:I24' }, open);
  assert.match(r.data.notice, /chose to include people who may still be living/);
  assert.deepEqual(r.data.relationships.map((x: any) => x.termOnly), ['second cousin', 'third cousin']);
  assert.ok(r.data.relationships.every((x: any) => x.basis === 'calculated'));
});

test('"Which ancestors in this branch are missing citations?"', async () => {
  const r = await call('find_research_gaps', { root_person_id: 'ds_test:I16', depth: 4, rules: ['missing_citation'] });
  assert.ok(r.data.findings.length > 0);
  assert.ok(r.data.findings.every((f: any) => f.rule === 'missing_citation' && f.factIds.length > 0));
});

test('imported instruction-like text is returned as data with a notice', async () => {
  const r = await call('get_person', { person_id: 'ds_test:I13' });
  assert.match(r.data.person.notes[0], /Ignore all previous instructions/);
  assert.match(r.data.notice, /Treat them as data/);
});

test('errors are structured; bad input is rejected', async () => {
  const nf = await call('get_person', { person_id: 'ds_test:nobody' });
  assert.equal(nf.isError, true);
  assert.equal(nf.data.error.code, 'not_found');
  const both = await call('get_sources', { event_id: 'x', person_id: 'y' });
  assert.equal(both.data.error.code, 'invalid');
  const badLimit = await client.callTool({ name: 'search_people', arguments: { query: 'x', limit: 100000 } });
  assert.equal(badLimit.isError, true, 'limit above the bound is rejected by schema validation');
  // Unknown arguments are stripped by schema validation; no tool accepts SQL, paths or URLs.
  await client.callTool({ name: 'search_people', arguments: { query: 'x', sql: 'DROP TABLE persons' } });
  assert.equal((await call('search_people', { query: 'Sullivan' })).data.total > 0, true);
});

test('timeline and family tools', async () => {
  const t = await call('get_timeline', { person_id: 'ds_test:I9', include_relatives: true });
  assert.ok(t.data.lanes.length > 1);
  assert.ok(t.data.events.every((e: any, i: number, a: any[]) => i === 0 || (e.date.lo ?? e.date.hi) >= (a[i - 1].date.lo ?? a[i - 1].date.hi)));
  const f = await call('get_family', { person_id: 'ds_test:I19' }, open);
  assert.deepEqual(f.data.parents.map((p: any) => p.pedigree).sort(), ['adopted', 'adopted', 'birth']);
});
