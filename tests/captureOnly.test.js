import test from 'node:test';
import assert from 'node:assert/strict';
import { Forest } from '../src/forest.js';

test('capture-only mode rejects raw benchmark requests', () => {
  const forest = Object.create(Forest.prototype);
  forest.settings = { impostorOnly: true };
  forest.benchmarkMode = 'auto';
  let updates = 0;
  forest.update = () => { updates++; };
  forest.setBenchmarkMode('raw');
  assert.equal(forest.benchmarkMode, 'auto');
  assert.equal(updates, 0);
  forest.setBenchmarkMode('impostor');
  assert.equal(forest.benchmarkMode, 'impostor');
  assert.equal(updates, 1);
});

test('raw fallback delegates to impostors and never creates source clones in capture-only mode', () => {
  const forest = Object.create(Forest.prototype);
  forest.settings = { impostorOnly: true };
  let impostorUpdates = 0;
  forest._updateImpostorBenchmark = () => { impostorUpdates++; };
  forest._ensureRawClones = () => { throw new Error('raw clones must not be created'); };
  forest._updateRawBenchmark();
  assert.equal(impostorUpdates, 1);
});
