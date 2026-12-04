import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const bytes = 'synthetic archive bytes';
const digest = createHash('md5').update(bytes).digest('base64');
const name = 'nightly/20261203T030000Z-01234567-89ab-cdef-0123-456789abcdef.tar.gz';
const bucket = 'fixture-bucket';
const project = 'fixture-project';
const writer = 'writer@fixture-project.iam.gserviceaccount.com';
const preload = `import assert from 'node:assert/strict';
let calls = 0;
process.on('exit', () => assert.equal(calls, process.argv[2] === 'metric' ? 2 : 3));
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  assert.equal(options.redirect, 'error');
  if (++calls === 1) {
    assert.equal(url.href, 'http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token');
    assert.equal(options.headers['Metadata-Flavor'], 'Google');
    return Response.json({ access_token: 'vm-token' });
  }
  assert.equal(options.method, 'POST');
  if (process.argv[2] === 'metric') {
    assert.equal(calls, 2);
    assert.equal(url.href, 'https://monitoring.googleapis.com/v3/projects/${project}/timeSeries');
    assert.equal(options.headers.Authorization, 'Bearer vm-token');
    const { timeSeries: [series] } = JSON.parse(options.body);
    assert.deepEqual(series.resource, { type: 'global', labels: { project_id: '${project}' } });
    assert.equal(series.metric.type, 'custom.googleapis.com/virtue_crew/' + process.argv[3] + '_last_success');
    const [point] = series.points;
    assert.ok(Math.abs(point.value.doubleValue - Date.now() / 1000) < 10);
    return Response.json({});
  }
  if (calls === 2) {
    assert.equal(decodeURIComponent(url.href), 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${writer}:generateAccessToken');
    assert.equal(options.headers.Authorization, 'Bearer vm-token');
    assert.deepEqual(JSON.parse(options.body).scope, ['https://www.googleapis.com/auth/devstorage.read_write']);
    return Response.json({ accessToken: 'writer-token' });
  }
  assert.equal(calls, 3);
  assert.equal(url.origin + url.pathname, 'https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    uploadType: 'media', ifGenerationMatch: '0', name: '${name}',
  });
  assert.equal(options.headers.Authorization, 'Bearer writer-token');
  assert.equal(options.headers['X-Goog-Hash'], 'md5=${digest}');
  assert.equal(options.body.type, 'application/gzip');
  assert.equal(await options.body.text(), '${bytes}');
  if (process.env.FAKE_GCS === 'reject') return new Response('writer-token', { status: 412 });
  return Response.json({ name: '${name}', size: '${bytes.length}',
    md5Hash: process.env.FAKE_GCS === 'corrupt' ? 'wrong' : '${digest}' });
};`;

function run(args, failure) {
  return spawnSync(process.execPath, [
    '--import', `data:text/javascript,${encodeURIComponent(preload)}`,
    fileURLToPath(new URL('./backup-cloud.mjs', import.meta.url)), ...args,
  ], {
    encoding: 'utf8',
    env: { ...process.env, BACKUP_PROJECT: project, BACKUP_BUCKET: bucket, BACKUP_WRITER: writer, FAKE_GCS: failure },
  });
}

test('the writer creates a checksum-verified object without a read probe', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'virtue-cloud-test-'));
  const archive = join(scratch, 'fixture.tar.gz');
  try {
    writeFileSync(archive, bytes);
    const uploaded = run(['upload', archive, name], '');
    assert.equal(uploaded.status, 0, uploaded.stderr);
    for (const failure of ['reject', 'corrupt']) {
      const refused = run(['upload', archive, name], failure);
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /Could not upload the backup archive/);
      assert.doesNotMatch(refused.stderr, /writer-token|vm-token/);
    }
  } finally {
    unlinkSync(archive);
    rmdirSync(scratch);
  }
});

test('the VM identity publishes both last-success gauges with Unix timestamps', () => {
  for (const job of ['backup', 'restore']) {
    const published = run(['metric', job], '');
    assert.equal(published.status, 0, published.stderr);
  }
});
