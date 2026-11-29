const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { resolve, join } = require('node:path');
const { test } = require('node:test');

const script = resolve(__dirname, '../scripts/app-version.cjs');

test('app versions apply the strongest bump once per first-parent integration', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'virtue-crew-version-'));
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Version Test', '-c', 'user.email=version@example.test', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (...message) => git('commit', '--allow-empty', ...message.flatMap(part => ['-m', part]));

  try {
    git('init', '--initial-branch=master', '--template=');
    commit('feat!: legacy release');
    const baseline = git('rev-parse', 'HEAD');
    function version(expected) {
      const result = spawnSync(process.execPath, [script, baseline], { cwd, encoding: 'utf8' });
      assert.equal(result.stdout.trim(), expected, result.stderr);
      assert.equal(result.status, 0);
    }

    version('1.0.0');
    commit('docs: explain migration', 'This example illustrates a footer:\nBREAKING CHANGE: sample text');
    version('1.0.1');

    git('switch', '-c', 'feature');
    commit('feat(schedule): add availability');
    commit('feat: add exceptions');
    commit('fix: correct an overlap');
    const featureCommit = git('rev-parse', 'HEAD');
    git('switch', 'master');
    git('merge', '--no-ff', '-m', 'feat!: ignore this merge subject', 'feature');
    version('1.1.0');
    version('1.1.0');

    const offFirstParent = spawnSync(process.execPath, [script, featureCommit], { cwd, encoding: 'utf8' });
    assert.notEqual(offFirstParent.status, 0);
    assert.match(offFirstParent.stderr, /first-parent history/);

    git('switch', '-c', 'breaking');
    commit('feat: add a format');
    commit('fix: simplify format', 'BREAKING CHANGE: remove the old format\n\nClients must switch formats.');
    git('switch', 'master');
    git('merge', '--no-ff', '-m', 'Merge pull request #2', 'breaking');
    version('2.0.0');
    commit('refactor: update storage', 'Reviewed-by: A. Developer\nBREAKING-CHANGE: remove a legacy field');
    version('3.0.0');
    commit('fix(api)!: remove another legacy field');
    version('4.0.0');
    commit('feat: add a command');
    version('4.1.0');
    commit('fix: repair error handling');
    version('4.1.1');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
