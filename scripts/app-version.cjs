const { execFileSync } = require('node:child_process');

const baseline = process.argv[2] ?? 'ae0e9c49896758733c343ac07ada6fa55264b86f';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const integrations = git('rev-list', '--first-parent', '--reverse', `${baseline}..HEAD`).split('\n').filter(Boolean);
const firstParent = git('rev-parse', integrations.length ? `${integrations[0]}^1` : 'HEAD');
if (firstParent !== baseline) throw new Error(`Version baseline ${baseline} must be in the first-parent history of HEAD.`);

const version = [1, 0, 0];
for (const commit of integrations) {
  const messages = git('log', '-z', '--no-merges', '--format=%B', `${commit}^1..${commit}`);
  const bump = messages.split('\0').reduce((strongest, message) => Math.min(strongest, bumpFor(message)), 2);
  version[bump]++;
  version.fill(0, bump + 1);
}
console.log(version.join('.'));

function bumpFor(message) {
  const subject = message.split('\n', 1)[0];
  const footer = message.search(/\r?\n[ \t]*\r?\n(?:[\w-]+|BREAKING CHANGE)(?:: | #)\S/);
  if (/^[a-z][a-z0-9-]*(?:\([^\s()]+\))?!: \S/i.test(subject)
    || (footer >= 0 && /^BREAKING[ -]CHANGE: \S/m.test(message.slice(footer)))) return 0;
  return /^feat(?:\([^\s()]+\))?: \S/i.test(subject) ? 1 : 2;
}
