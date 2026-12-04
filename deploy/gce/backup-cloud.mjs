import { createHash } from 'node:crypto';
import { openAsBlob } from 'node:fs';

const { BACKUP_PROJECT: project, BACKUP_BUCKET: bucket, BACKUP_WRITER: writer } = process.env;

async function request(url, options, timeout = 10_000) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeout) });
  if (!response.ok) {
    console.error(`${new URL(url).hostname} returned HTTP ${response.status}`);
    throw new Error();
  }
  return response;
}

async function upload(archive, name, vmToken) {
  const credentials = await request(`https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(writer)}:generateAccessToken`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${vmToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: ['https://www.googleapis.com/auth/devstorage.read_write'] }),
  });
  const { accessToken } = await credentials.json();
  if (typeof accessToken !== 'string' || !accessToken) throw new Error();

  const body = await openAsBlob(archive, { type: 'application/gzip' });
  const checksum = createHash('md5');
  for await (const chunk of body.stream()) checksum.update(chunk);
  const digest = checksum.digest('base64');

  // Object creation must not make the read probes used by the gcloud CLI.
  const url = new URL(`https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o`);
  url.search = new URLSearchParams({ uploadType: 'media', ifGenerationMatch: '0', name });
  const response = await request(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'X-Goog-Hash': `md5=${digest}` },
    body,
  }, 10 * 60 * 1000);
  const object = await response.json();
  if (object.name !== name || object.size !== String(body.size) || object.md5Hash !== digest) throw new Error();
}

async function publishMetric(job, token) {
  const now = new Date();
  await request(`https://monitoring.googleapis.com/v3/projects/${encodeURIComponent(project)}/timeSeries`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ timeSeries: [{
      metric: { type: `custom.googleapis.com/virtue_crew/${job}_last_success` },
      resource: { type: 'global', labels: { project_id: project } },
      points: [{ interval: { endTime: now.toISOString() }, value: { doubleValue: Math.floor(now.getTime() / 1000) } }],
    }] }),
  });
}

const [, , command, arg, name] = process.argv;
try {
  const metadata = await request('http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token', {
    headers: { 'Metadata-Flavor': 'Google' },
  });
  const { access_token: token } = await metadata.json();
  if (typeof token !== 'string' || !token) throw new Error();
  if (command === 'upload') await upload(arg, name, token);
  else if (command === 'metric' && (arg === 'backup' || arg === 'restore')) await publishMetric(arg, token);
  else throw new Error();
} catch {
  console.error(command === 'upload' ? 'Could not upload the backup archive' : 'Could not publish the last-success metric');
  process.exitCode = 1;
}
