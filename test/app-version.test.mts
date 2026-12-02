import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/app-version.mts', import.meta.url));

test('app versions apply the strongest bump once per first-parent integration', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'virtue-crew-version-'));
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Version Test', '-c', 'user.email=version@example.test', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (...message: string[]) => git('commit', '--allow-empty', ...message.flatMap(part => ['-m', part]));

  try {
    git('init', '--initial-branch=master', '--template=');
    commit('feat!: legacy release');
    const baseline = git('rev-parse', 'HEAD');
    function version(expected: string) {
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

test('changelog groups all non-merge subjects by integration and lists newest versions first', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'virtue-crew-changelog-'));
  const git = (date: string, ...args: string[]) => execFileSync('git', [
    '-c', 'user.name=History Test', '-c', 'user.email=history@example.test', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd, env: { ...process.env, GIT_AUTHOR_DATE: '2025-01-01T12:00:00Z', GIT_COMMITTER_DATE: `${date}T12:00:00Z` }, encoding: 'utf8' }).trim();
  const commit = (date: string, subject: string) => git(date, 'commit', '--allow-empty', '-m', subject);

  try {
    git('2025-01-01', 'init', '--initial-branch=master', '--template=');
    commit('2025-01-01', 'feat!: initialize the crew');
    git('2025-01-01', 'switch', '-c', 'baseline-changes');
    commit('2025-01-02', 'style: use crew colors');
    git('2025-01-02', 'switch', 'master');
    git('2025-01-03', 'merge', '--no-ff', '-m', 'feat!: baseline merge', 'baseline-changes');
    const baseline = git('2025-01-03', 'rev-parse', 'HEAD');
    commit('2025-01-04', 'fix: allow sign-in (#17)');
    git('2025-01-04', 'switch', '-c', 'feature');
    commit('2025-01-05', 'feat: schedule meetups');
    commit('2025-01-06', 'style: polish meetup cards');
    git('2025-01-06', 'switch', 'master');
    commit('2025-01-07', 'docs: explain meetup setup (#18) in the guide');
    const direct = git('2025-01-07', 'rev-parse', 'HEAD');
    git('2025-01-08', 'switch', 'feature');
    git('2025-01-08', 'merge', '--no-ff', '-m', 'Merge pull request #19 from test/master', 'master');
    git('2025-01-08', 'switch', 'master');
    git('2025-01-09', 'merge', '--no-ff', '-m', 'Merge pull request #20: integrate the feature', 'feature');
    commit('2025-01-10', 'style: wrap long subjects');
    const latest = git('2025-01-10', 'rev-parse', 'HEAD');

    const output = join(cwd, 'changelog.json');
    const result = spawnSync(process.execPath, [script, '--changelog', output, baseline], { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), [
      { version: '1.1.1', date: '2025-01-10', changes: ['style: wrap long subjects'], commitSha: latest },
      { version: '1.1.0', date: '2025-01-09', changes: ['style: polish meetup cards', 'feat: schedule meetups'], prNumber: 20 },
      { version: '1.0.2', date: '2025-01-07', changes: ['docs: explain meetup setup (#18) in the guide'], commitSha: direct },
      { version: '1.0.1', date: '2025-01-04', changes: ['fix: allow sign-in (#17)'], prNumber: 17 },
      { version: '1.0.0', date: '2025-01-03', changes: ['style: use crew colors', 'feat!: initialize the crew'], commitSha: baseline },
    ]);
    const version = execFileSync(process.execPath, [script, baseline], { cwd, encoding: 'utf8' }).trim();
    assert.equal(version, '1.1.1');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
