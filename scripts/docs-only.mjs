import { execFileSync } from 'node:child_process';

const [base, merge] = process.argv.slice(2);
const sha = /^[a-f0-9]{40}$/;
if (!sha.test(base) || !sha.test(merge)) throw new Error('Expected the PR base and test merge commit SHAs.');

const docs = new Set([
  '.agents/skills/virtue-new-feature/SKILL.md',
  'AGENTS.md',
  'README.md',
  'client/android/README.md',
  'deploy/gce/README.md',
  'docs/operations.md',
]);
const changes = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', base, merge, '--'], { encoding: 'utf8' });
const paths = changes.split('\0');
const terminated = paths.pop() === '';
const isDocs = path => docs.has(path) || path === 'docs/plans.md' || path.startsWith('docs/plans/');
console.log(terminated && paths.length > 0 && paths.every(isDocs));
