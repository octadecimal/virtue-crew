import assert from 'node:assert/strict';
import test from 'node:test';
import { setupStepIds, shownSetupStep } from '../src/setup-steps.ts';

test('setup shows eight steps', () => {
  assert.deepEqual(setupStepIds, [1, 'crewCode', 2, 4, 5, 6, 7, 8]);
});

test('every stored setup step resumes at its shown step, including the removed one', () => {
  // Stored value, then the step number the member sees. 3 was "How your free time works".
  for (const [stored, shown] of [[0, 1], [1, 1], [2, 3], [3, 4], [4, 4], [5, 5], [6, 6], [7, 7], [8, 8]]) {
    assert.equal(shownSetupStep(stored, false) + 1, shown, `stored step ${stored}`);
  }
  assert.equal(shownSetupStep(1, true) + 1, 2, 'The Crew Code');
});
