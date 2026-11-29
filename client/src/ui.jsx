import * as AlertDialog from '@radix-ui/react-alert-dialog';
import * as Switch from '@radix-ui/react-switch';
import { forwardRef, useEffect, useId, useState } from 'react';
import { version } from '../../package.json';
import { useAction } from './api.js';

export function Brand() {
  return <div className="brand"><span className="brand-mark" aria-hidden="true">✳</span>Virtue Crew</div>;
}

export function AppVersion({ className }) {
  return <p className={`text-xs text-muted ${className}`}>v{import.meta.env.VITE_APP_VERSION || `${version}-dev`}</p>;
}

export const Button = forwardRef(function Button({ variant, className = '', type = 'button', ...props }, ref) {
  return <button ref={ref} type={type} className={`button ${variant || 'primary'} ${className}`} {...props} />;
});

export function Avatar({ displayName, photoUrl, className = '', lazy = false }) {
  const [failedUrl, setFailedUrl] = useState(null);
  return (
    <span className={`avatar ${className}`} aria-hidden="true">
      {photoUrl && photoUrl !== failedUrl
        ? <img src={photoUrl} alt="" loading={lazy ? 'lazy' : undefined} onError={() => setFailedUrl(photoUrl)} />
        : displayName.trim().split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0]?.toUpperCase()).join('')}
    </span>
  );
}

export function Intro({ eyebrow, title, children, summary }) {
  useEffect(() => {
    document.title = `${title} · Virtue Crew`;
  }, [title]);
  return (
    <section className="intro">
      {eyebrow && <p className="eyebrow">{eyebrow}</p>}
      <h1>{title}</h1>
      {summary && <p className="subtitle">{summary}</p>}
      {children}
    </section>
  );
}

export function Field({ label, optional, hint, error, ...props }) {
  const id = useId();
  const invalid = error && props['aria-invalid'];
  return (
    <label className="field">
      <span><span id={`${id}-label`}>{label}</span>{optional && <span className="optional">Optional</span>}</span>
      <input {...props} aria-labelledby={`${id}-label`} aria-describedby={invalid || hint ? id : undefined} />
      {error ? (
        // Keep the next control under the pointer when a blur shows a validation message.
        <span className="grid">
          <span id={invalid ? undefined : id} className={`hint col-start-1 row-start-1 ${invalid ? 'invisible' : ''}`}>{hint}</span>
          <span key={String(Boolean(invalid))} id={invalid ? id : undefined} role={invalid ? 'alert' : undefined}
            className={`hint text-error col-start-1 row-start-1 ${invalid ? '' : 'invisible'}`}>{error}</span>
        </span>
      ) : hint && <span id={id} className="hint">{hint}</span>}
    </label>
  );
}

export function Setting({ title, description, checked, onCheckedChange, disabled }) {
  const id = useId();
  return (
    <div className="setting">
      <label htmlFor={id}>
        <strong id={`${id}-label`}>{title}</strong>
        <span id={`${id}-help`}>{description}</span>
      </label>
      <Switch.Root id={id} checked={checked} disabled={disabled} onCheckedChange={onCheckedChange}
        aria-labelledby={`${id}-label`} aria-describedby={`${id}-help`} className="switch">
        <Switch.Thumb className="switch-thumb" />
      </Switch.Root>
    </div>
  );
}

export function Feedback({ action, className = '' }) {
  return <p className={`feedback ${action.error ? 'text-error' : ''} ${className}`} role="status">
    {action.error || action.feedback || (action.pending ? 'Working…' : '')}
  </p>;
}

export function Loading() {
  return <p className="mt-6 text-muted" role="status">Loading…</p>;
}

export function RequestError({ children, onRetry }) {
  return (
    <div className="panel mt-5">
      <p className="text-error" role="alert">{children}</p>
      {onRetry && <Button variant="quiet" className="mt-3" onClick={onRetry}>Try again</Button>}
    </div>
  );
}

export function ConfirmAction({ children, title, description, fields, onConfirm, action, variant = 'quiet' }) {
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger asChild>
        <Button variant={variant} disabled={action.pending}>{children}</Button>
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="dialog-overlay" />
        <AlertDialog.Content className="dialog">
          <AlertDialog.Title asChild><h2>{title}</h2></AlertDialog.Title>
          <AlertDialog.Description className="subtitle">{description}</AlertDialog.Description>
          {fields && <div className="mt-4">{fields}</div>}
          <div className="dialog-actions">
            <AlertDialog.Cancel asChild><Button variant="quiet">Cancel</Button></AlertDialog.Cancel>
            <AlertDialog.Action asChild><Button onClick={onConfirm}>{title}</Button></AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export function CopyLink({ label, url, autoFocus }) {
  const action = useAction();
  const id = useId();
  return (
    <>
      <label htmlFor={id} className="sr-only">{label}</label>
      <div className="copy-row">
        <input className="control" id={id} value={url} readOnly spellCheck={false} autoFocus={autoFocus}
          onFocus={(event) => event.target.select()} />
        <Button variant="quiet" disabled={action.pending} onClick={() => action.run(async () => {
          if (navigator.clipboard?.writeText) {
            try {
              await navigator.clipboard.writeText(url);
              return;
            } catch {
              // Older or embedded browsers can require a selected field.
            }
          }
          document.getElementById(id).select();
          if (!document.execCommand('copy')) throw new Error('Select the link and copy it manually.');
        }, 'Link copied.')}>Copy link</Button>
      </div>
      <Feedback action={action} />
    </>
  );
}
