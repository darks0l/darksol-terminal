import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCodebaseGraph, contextCodebaseGraph, deadzonesCodebaseGraph, entrypointsCodebaseGraph, explainCodebaseGraph, graphCodebaseMemory, hotspotsCodebaseGraph, impactCodebaseGraph, ingestCodebase, ownersCodebaseGraph, searchCodebaseGraph } from '../src/memory/codebase.js';

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'darksol-codebase-'));
  const src = join(root, 'src');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(root, 'package.json'), '{"name":"fixture"}\n');
  writeFileSync(join(src, 'payments.js'), 'export function chargeCard() { return true; }\n');
  writeFileSync(join(src, 'orders.js'), [
    "import { chargeCard } from './payments.js';",
    "import chalk from 'chalk';",
    'export class OrderService { submit() { return chargeCard(); } }',
    'export const createOrder = () => new OrderService();',
    '',
  ].join('\n'));
  return root;
}

test('buildCodebaseGraph creates file, symbol, package, and import edges', async () => {
  const root = makeFixture();
  try {
    const graph = await buildCodebaseGraph(root, { project: 'fixture' });
    const ids = graph.nodes.map((node) => node.id);
    const edgeKeys = graph.edges.map((edge) => `${edge.from}->${edge.to}:${edge.type}`);

    assert.ok(ids.includes('file:src/orders.js'));
    assert.ok(ids.includes('file:src/payments.js'));
    assert.ok(ids.includes('symbol:src/orders.js#OrderService'));
    assert.ok(ids.includes('symbol:src/orders.js#createOrder'));
    assert.ok(ids.includes('package:chalk'));
    assert.ok(edgeKeys.includes('file:src/orders.js->file:src/payments.js:IMPORTS'));
    assert.ok(edgeKeys.includes('file:src/orders.js->package:chalk:IMPORTS'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ingestCodebase stores searchable ReMEM subgraph context', async () => {
  const root = makeFixture();
  const dbRoot = mkdtempSync(join(tmpdir(), 'darksol-codebase-db-'));
  const dbPath = join(dbRoot, 'remem.db');
  try {
    const result = await ingestCodebase(root, { project: 'fixture', dbPath });
    assert.equal(result.project, 'fixture');
    assert.ok(result.nodesStored >= 5);
    assert.ok(result.edgesLinked >= 4);

    const search = await searchCodebaseGraph('OrderService', { project: 'fixture', dbPath, limit: 5 });
    assert.ok(search.results.some((entry) => entry.metadata?.name === 'OrderService'));

    const impact = await impactCodebaseGraph('orders.js', { project: 'fixture', dbPath, limit: 5, neighborLimit: 10 });
    const names = impact.results.map((entry) => entry.metadata?.name);
    assert.ok(names.includes('payments.js') || names.includes('chargeCard'));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dbRoot, { recursive: true, force: true });
  }
});

test('ingestCodebase stores scoped resource metadata and context honors grants', async () => {
  const root = makeFixture();
  const dbRoot = mkdtempSync(join(tmpdir(), 'darksol-codebase-db-'));
  const dbPath = join(dbRoot, 'remem.db');
  const resourceUri = 'memory://codebase/fixture/graph';
  try {
    const result = await ingestCodebase(root, {
      project: 'fixture',
      dbPath,
      resourceUri,
      requiredScopes: 'codebase:read,graph:snapshot',
    });
    assert.equal(result.resourceUri, resourceUri);
    assert.deepEqual(result.requiredScopes, ['codebase:read', 'graph:snapshot']);

    const blocked = await contextCodebaseGraph('OrderService', {
      project: 'fixture',
      dbPath,
      resourceUri,
      grantScopes: 'codebase:read',
      limit: 5,
      neighborLimit: 10,
    });
    assert.equal(blocked.results.length, 0);
    assert.equal(blocked.linksTraversed, 0);

    const allowed = await contextCodebaseGraph('OrderService', {
      project: 'fixture',
      dbPath,
      resourceUri,
      grantScopes: 'codebase:read,graph:snapshot',
      limit: 5,
      neighborLimit: 10,
    });
    assert.ok(allowed.results.some((entry) => entry.metadata?.name === 'OrderService'));
    assert.ok(allowed.context.includes('OrderService'));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dbRoot, { recursive: true, force: true });
  }
});

test('advanced codebase graph helpers expose graph, explain, and inventory slices', async () => {
  const root = makeFixture();
  const dbRoot = mkdtempSync(join(tmpdir(), 'darksol-codebase-db-'));
  const dbPath = join(dbRoot, 'remem.db');
  try {
    await ingestCodebase(root, { project: 'fixture', dbPath });

    const graph = await graphCodebaseMemory('OrderService', {
      project: 'fixture',
      dbPath,
      displayType: 'inventory',
      limit: 5,
      neighborLimit: 10,
    });
    assert.equal(graph.name, 'Codebase Graph as memory');
    assert.equal(graph.displayType, 'inventory');
    assert.ok(Array.isArray(graph.nodes));
    assert.ok(graph.inventory.owners.some((item) => item.owner === 'src'));

    const explain = await explainCodebaseGraph('OrderService', {
      project: 'fixture',
      dbPath,
      connectionTypes: 'calls',
      limit: 5,
      neighborLimit: 10,
    });
    assert.match(explain.summary, /OrderService/);
    assert.match(explain.context, /OrderService/);

    const entrypoints = await entrypointsCodebaseGraph({ project: 'fixture', dbPath, limit: 5 });
    assert.ok(entrypoints.length >= 1);

    const owners = await ownersCodebaseGraph({ project: 'fixture', dbPath, limit: 5 });
    assert.ok(owners.some((item) => item.owner === 'src'));

    const hotspots = await hotspotsCodebaseGraph({ project: 'fixture', dbPath, limit: 5 });
    assert.ok(hotspots.length >= 1);

    const deadzones = await deadzonesCodebaseGraph({ project: 'fixture', dbPath, limit: 5 });
    assert.ok(Array.isArray(deadzones));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dbRoot, { recursive: true, force: true });
  }
});
