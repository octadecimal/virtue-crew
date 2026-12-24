import { ChevronRight, ExternalLink, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { request, useResource, type ResourceRequest } from './api';
import { dateRange } from './time.ts';
import { appVersion, automaticDialogBlockers, Button, formEditing, Loading, RequestError } from './ui';

type ChangelogData = { version: string; date: string; changes: string[]; prNumber?: number; commitSha?: string }[];

const repositoryUrl = 'https://github.com/octadecimal/virtue-crew';
const releaseVersion = /^\d+\.\d+\.\d+$/;
const loadedRelease = appVersion.replace(/-pr\.\d+$/, '');
const versionOrder = new Intl.Collator('en', { numeric: true });
const releaseCheckInterval = 3 * 60_000;

function ReleaseEntries({ entries }: { entries: ChangelogData }) {
  return (
    <div className="changelog-entries">
      {entries.map(({ version, date, changes, prNumber, commitSha }) => (
        <article className="panel" key={version}>
          <div className="section-heading">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <h3>v{version}</h3>
              {(prNumber || commitSha) && (
                <a className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-muted underline underline-offset-2 hover:text-foreground"
                  href={prNumber ? `${repositoryUrl}/pull/${prNumber}` : `${repositoryUrl}/commit/${commitSha}`}
                  target="_blank" rel="noopener noreferrer">
                  {prNumber ? `PR #${prNumber}` : `Commit ${commitSha?.slice(0, 7)}`}
                  <ExternalLink size={12} aria-hidden="true" />
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              )}
            </div>
            <time className="hint" dateTime={date}>{dateRange(date, date)}</time>
          </div>
          <ul className="mt-2 list-disc space-y-1 break-words pl-5 text-base">
            {[...changes].reverse().map((subject, index) => <li key={index}>{subject}</li>)}
          </ul>
        </article>
      ))}
    </div>
  );
}

export function ChangelogEntries({ path, api }: { path: string; api: ResourceRequest<ChangelogData> }) {
  const { data, error, refresh } = useResource(path, api);
  return (
    <>
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {data && <ReleaseEntries entries={data} />}
    </>
  );
}

export function ReleaseUpdate({ paused }: { paused: boolean }) {
  const [available, setAvailable] = useState<ChangelogData>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const dismissed = useRef<string>();

  useEffect(() => {
    if (!releaseVersion.test(loadedRelease)) return;
    const controller = new AbortController();
    let checking = false;
    async function check() {
      if (document.visibilityState !== 'visible' || checking) return;
      checking = true;
      try {
        const entries = await request<ChangelogData>('/changelog', { signal: controller.signal });
        if (!controller.signal.aborted && entries) {
          setAvailable(entries.filter(({ version }) => releaseVersion.test(version) && versionOrder.compare(version, loadedRelease) > 0));
        }
      } catch {
        // A failed background check can be retried on the next focus or interval.
      } finally {
        checking = false;
      }
    }
    void check();
    const interval = window.setInterval(check, releaseCheckInterval);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);

  const latest = available[0]?.version;
  useEffect(() => {
    const node = dialog.current;
    if (paused || !latest || !node) return;
    const show = () => {
      if (node.open || dismissed.current === latest || document.visibilityState !== 'visible'
        || document.querySelector(automaticDialogBlockers)) return;
      node.showModal();
    };
    show();
    const observer = new MutationObserver(show);
    observer.observe(document.body, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'data-state', 'data-release-editing'],
    });
    document.addEventListener('visibilitychange', show);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', show);
    };
  }, [latest, paused]);

  return !paused && latest ? (
    <dialog className="changelog-dialog release-update-dialog" ref={dialog}
      aria-labelledby="release-update-title" aria-describedby="release-update-copy"
      onCancel={() => { dismissed.current = latest; }}>
      <div className="px-5 py-4">
        <h2 id="release-update-title" className="text-lg">A new version is available</h2>
        <p id="release-update-copy" className="hint mt-1">Refresh Virtue Crew to get these updates.</p>
      </div>
      <section className="changelog-history" aria-label="What changed" tabIndex={0}>
        <ReleaseEntries entries={available} />
      </section>
      <div className="flex justify-end border-t border-border px-5 py-3">
        <Button onClick={() => {
          if (document.querySelector(formEditing)) dialog.current?.close();
          else window.location.reload();
        }}>OK, refresh</Button>
      </div>
    </dialog>
  ) : null;
}

export function WhatsNew({ api }: { api: ResourceRequest<ChangelogData> }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const history = useRef<HTMLElement>(null);

  return (
    <>
      <button type="button" className="profile-row" aria-haspopup="dialog" ref={trigger} onClick={() => {
        dialog.current?.showModal();
        if (history.current) history.current.scrollTop = 0;
        setOpen(true);
      }}>
        <span className="min-w-0 flex-1 font-semibold">What’s New</span>{' '}
        <span className="text-sm text-muted">v{appVersion}</span>
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />
      </button>
      <dialog className="changelog-dialog" ref={dialog} aria-labelledby="header-changelog-title" onClose={(event) => {
        // A queued close event can arrive after the dialog has reopened.
        if (event.currentTarget.open) return;
        setOpen(false);
        trigger.current?.focus();
      }}>
        <div className="changelog-heading">
          <h2 id="header-changelog-title" className="text-lg">Changelog</h2>
          <button type="button" className="changelog-close" aria-label="Close changelog" onClick={() => dialog.current?.close()}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <section className="changelog-history" aria-label="Release history" tabIndex={0} ref={history}>
          {open && <ChangelogEntries path="/changelog" api={api} />}
        </section>
      </dialog>
    </>
  );
}
