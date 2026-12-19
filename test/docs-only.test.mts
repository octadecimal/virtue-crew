import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/docs-only.mjs', import.meta.url));

test('classifies only allowlisted documentation changes in the release tree', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'virtue-crew-docs-only-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Docs Test', '-c', 'user.email=docs@example.test', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  function commit(subject: string) {
    git('add', '--all');
    git('commit', '-m', subject);
    return git('rev-parse', 'HEAD');
  }
  function classify(base: string, merge: string) {
    return spawnSync(process.execPath, [script, base, merge], { cwd, encoding: 'utf8' });
  }
  function expectDocsOnly(base: string, merge: string, expected: boolean) {
    const result = classify(base, merge);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), String(expected));
  }

  git('init', '--initial-branch=master', '--template=');
  mkdirSync(join(cwd, 'docs'));
  mkdirSync(join(cwd, 'client', 'public'), { recursive: true });
  writeFileSync(join(cwd, 'README.md'), 'README');
  writeFileSync(join(cwd, 'client', 'public', 'help.md'), 'Packaged public asset');
  const initial = commit('initial tree');

  writeFileSync(join(cwd, 'docs', 'operations.md'), 'Operations');
  writeFileSync(join(cwd, 'AGENTS.md'), 'Repository guidance');
  for (const path of ['.agents/skills/virtue-new-feature/SKILL.md', 'client/android/README.md', 'deploy/gce/README.md']) {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'Documentation');
  }
  rmSync(join(cwd, 'README.md'));
  const docs = commit('add and remove known docs');
  expectDocsOnly(initial, docs, true);
  expectDocsOnly(docs, docs, false);

  writeFileSync(join(cwd, 'docs', 'operations.md'), 'Updated operations');
  writeFileSync(join(cwd, 'client', 'public', 'help.md'), 'Updated packaged asset');
  const mixed = commit('edit docs and runtime markdown');
  expectDocsOnly(docs, mixed, false);

  writeFileSync(join(cwd, 'docs', 'unknown.md'), 'Unclassified');
  const unknown = commit('add unknown file under docs');
  expectDocsOnly(mixed, unknown, false);

  git('mv', 'client/public/help.md', 'README.md');
  const renamed = commit('rename runtime markdown to a known docs path');
  expectDocsOnly(unknown, renamed, false);
  expectDocsOnly(renamed, unknown, false);

  git('switch', '-c', 'delete-runtime', mixed);
  git('rm', 'client/public/help.md');
  const deleted = commit('delete runtime asset');
  expectDocsOnly(mixed, deleted, false);

  git('switch', 'master');
  const beforePlans = git('rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'docs', 'plans.md'), 'Planning index');
  mkdirSync(join(cwd, 'docs', 'plans', 'mockups', 'search'), { recursive: true });
  writeFileSync(join(cwd, 'docs', 'plans', 'search.md'), 'Plan');
  writeFileSync(join(cwd, 'docs', 'plans', 'mockups', 'search', '2.html'), 'Mockup');
  const plans = commit('add planning index, plan, and mockup');
  expectDocsOnly(beforePlans, plans, true);

  writeFileSync(join(cwd, 'docs', 'plansx.md'), 'Not a plan');
  const lookalike = commit('add file beside the planning paths');
  expectDocsOnly(plans, lookalike, false);

  const invalid = classify('a'.repeat(40), deleted);
  assert.notEqual(invalid.status, 0);
  assert.equal(invalid.stdout, '');
});
