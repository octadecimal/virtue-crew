import { X } from 'lucide-react';
import { useRef, useState } from 'react';
import { useResource } from './api.js';
import { dateRange } from './time.js';
import { appVersion, Loading, RequestError } from './ui.jsx';

export function ChangelogEntries({ path, api }) {
  const { data, error, refresh } = useResource(path, api);
  return (
    <>
      {error && <RequestError onRetry={refresh}>{error}</RequestError>}
      {!data && !error && <Loading />}
      {data && (
        <div className="changelog-entries">
          {data.map(({ version, date, changes }) => (
            <article className="panel" key={version}>
              <div className="section-heading">
                <h3>v{version}</h3>
                <time className="hint" dateTime={date}>{dateRange(date, date)}</time>
              </div>
              <ul className="mt-2 list-disc space-y-1 break-words pl-5 text-sm">
                {changes.map((subject, index) => <li key={index}>{subject}</li>)}
              </ul>
            </article>
          ))}
        </div>
      )}
    </>
  );
}

export function HeaderChangelog({ api }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const dialog = useRef(null);
  const history = useRef(null);

  return (
    <>
      <button type="button" className="header-version" aria-label={`Open changelog, version ${appVersion}`}
        aria-haspopup="dialog" ref={trigger} onClick={() => {
          dialog.current.showModal();
          history.current.scrollTop = 0;
          setOpen(true);
        }}>
        v{appVersion}
      </button>
      <dialog className="changelog-dialog" ref={dialog} aria-labelledby="header-changelog-title" onClose={(event) => {
        // A queued close event can arrive after the dialog has reopened.
        if (event.currentTarget.open) return;
        setOpen(false);
        trigger.current?.focus();
      }}>
        <div className="changelog-heading">
          <h2 id="header-changelog-title" className="text-lg">Changelog</h2>
          <button type="button" className="changelog-close" aria-label="Close changelog" onClick={() => dialog.current.close()}>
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
