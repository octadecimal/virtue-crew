import * as AlertDialog from '@radix-ui/react-alert-dialog';
import * as Switch from '@radix-ui/react-switch';
import { forwardRef, useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { version } from '../../package.json';
import { useAction } from './api.js';

export const appVersion = import.meta.env.VITE_APP_VERSION || `${version}-dev`;

export function Brand({ to }) {
  const Element = to ? Link : 'div';
  return <Element to={to} className="brand"><span className="brand-mark" aria-hidden="true">✳</span>Virtue Crew</Element>;
}

export function AppVersion({ className }) {
  return <p className={`text-xs text-muted ${className}`}>v{appVersion}</p>;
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

export function Field({ label, optional, hint, as: Control = 'input', ...props }) {
  const id = useId();
  return (
    <label className="field">
      <span><span id={`${id}-label`}>{label}</span>{optional && <span className="optional">Optional</span>}</span>
      <Control {...props} aria-labelledby={`${id}-label`} aria-describedby={hint ? id : undefined} />
      {hint && <span id={id} className="hint">{hint}</span>}
    </label>
  );
}

export function Setting({ title, description, checked, onCheckedChange, disabled, busy }) {
  const id = useId();
  return (
    <div className="setting">
      <label htmlFor={id}>
        <strong id={`${id}-label`}>{title}</strong>
        {description && <span id={`${id}-help`}>{description}</span>}
      </label>
      <Switch.Root id={id} checked={checked} disabled={disabled} aria-disabled={busy || undefined}
        onCheckedChange={busy ? undefined : onCheckedChange}
        aria-labelledby={`${id}-label`} aria-describedby={description ? `${id}-help` : undefined} className="switch">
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

export function ConfirmAction({
  children, title, description, fields, onConfirm, action, disabled, triggerLabel, variant = 'quiet',
  confirmLabel = title, confirmVariant,
}) {
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger asChild>
        <Button variant={variant} disabled={disabled || action.pending} aria-label={triggerLabel}>{children}</Button>
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="dialog-overlay" />
        <AlertDialog.Content className="dialog">
          <AlertDialog.Title asChild><h2>{title}</h2></AlertDialog.Title>
          <AlertDialog.Description className="subtitle">{description}</AlertDialog.Description>
          {fields && <div className="mt-4">{fields}</div>}
          <div className="dialog-actions">
            <AlertDialog.Cancel asChild><Button variant="quiet">Cancel</Button></AlertDialog.Cancel>
            <AlertDialog.Action asChild><Button variant={confirmVariant} onClick={onConfirm}>{confirmLabel}</Button></AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export function CopyLink({ label, url, message, autoFocus, rows }) {
  const action = useAction();
  const id = useId();
  const Control = rows ? 'textarea' : 'input';
  const value = message ? `${message}\n\n${url}` : url;
  const copyItem = message ? 'Invitation' : 'Link';
  return (
    <>
      <label htmlFor={id} className="sr-only">{label}</label>
      <div className={rows ? 'copy-row min-[561px]:items-start' : 'copy-row'}>
        <Control className="control" id={id} value={value} rows={rows} wrap={rows === 1 ? 'off' : undefined}
          readOnly spellCheck={false} autoFocus={autoFocus}
          onFocus={(event) => event.target.select()} />
        <Button variant="quiet" disabled={action.pending} onClick={() => action.run(async () => {
          if (navigator.clipboard?.writeText) {
            try {
              await navigator.clipboard.writeText(value);
              return;
            } catch {
              // Older or embedded browsers can require a selected field.
            }
          }
          document.getElementById(id).select();
          if (!document.execCommand('copy')) throw new Error(`Select the ${copyItem.toLowerCase()} and copy it manually.`);
        }, `${copyItem} copied.`)}>Copy {copyItem.toLowerCase()}</Button>
      </div>
      <Feedback action={action} />
    </>
  );
}
