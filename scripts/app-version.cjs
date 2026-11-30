const { execFileSync } = require('node:child_process');
const { writeFileSync } = require('node:fs');

const [argument, changelogPath, changelogBaseline] = process.argv.slice(2);
const writeChangelog = argument === '--changelog';
if (writeChangelog && !changelogPath) throw new Error('Specify a changelog output path.');
const baseline = (writeChangelog ? changelogBaseline : argument) ?? 'ae0e9c49896758733c343ac07ada6fa55264b86f';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const integrations = git('rev-list', '--first-parent', '--reverse', `${baseline}..HEAD`).split('\n').filter(Boolean);
const firstParent = git('rev-parse', integrations.length ? `${integrations[0]}^1` : 'HEAD');
if (firstParent !== baseline) throw new Error(`Version baseline ${baseline} must be in the first-parent history of HEAD.`);

const version = [1, 0, 0];
const changelog = [];
if (writeChangelog) addRelease(baseline, commitsIn(baseline));
for (const commit of integrations) {
  const commits = commitsIn(`${commit}^1..${commit}`);
  const bump = commits.reduce((strongest, { message }) => Math.min(strongest, bumpFor(message)), 2);
  version[bump]++;
  version.fill(0, bump + 1);
  if (writeChangelog) addRelease(commit, commits);
}
if (writeChangelog) writeFileSync(changelogPath, JSON.stringify(changelog.reverse()) + '\n');
else console.log(version.join('.'));

function commitsIn(revisions) {
  const fields = git('log', '-z', '--no-merges', '--format=%s%x00%B', revisions).split('\0');
  const commits = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    commits.push({ subject: fields[index], message: fields[index + 1] });
  }
  return commits;
}

function addRelease(commit, commits) {
  changelog.push({
    version: version.join('.'),
    date: git('show', '-s', '--format=%cs', commit),
    changes: commits.map(({ subject }) => subject),
  });
}

function bumpFor(message) {
  const subject = message.split('\n', 1)[0];
  const footer = message.search(/\r?\n[ \t]*\r?\n(?:[\w-]+|BREAKING CHANGE)(?:: | #)\S/);
  if (/^[a-z][a-z0-9-]*(?:\([^\s()]+\))?!: \S/i.test(subject)
    || (footer >= 0 && /^BREAKING[ -]CHANGE: \S/m.test(message.slice(footer)))) return 0;
  return /^feat(?:\([^\s()]+\))?: \S/i.test(subject) ? 1 : 2;
}
