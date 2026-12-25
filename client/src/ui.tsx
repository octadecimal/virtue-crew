import { useDialogViewport } from './dialog-viewport';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import * as Switch from '@radix-ui/react-switch';
import { Check, ChevronRight, Eye, EyeOff, LoaderCircle, X } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ComponentPropsWithoutRef, type FocusEvent, type ReactNode, type RefObject } from 'react';
import { Link, type To } from 'react-router-dom';
import { version } from '../../package.json';
import mark from '../assets/virtue-crew-mark.svg';
import { useAction } from './api';
import { isAndroid, nativeResume, urls } from './native';
import { localTimestamp, relativeTime } from './time';

export const appVersion = import.meta.env.VITE_APP_VERSION || `${version}-dev`;
export const formEditing = '[data-release-editing]';
export const openDialogs = 'dialog[open], :is([role="dialog"], [role="alertdialog"])[data-state="open"]';
export const automaticDialogBlockers = `${openDialogs}, ${formEditing}`;

export function Brand({ to }: { to?: To }) {
  const name = <><img src={mark} alt="" className="brand-mark" /><span>Virtue Crew</span></>;
  return to ? <Link to={to} className="brand">{name}</Link> : <div className="brand">{name}</div>;
}

export function TopicNavigation({ label, topics }: { label: string; topics: readonly { id: string; title: string }[] }) {
  // Two or three columns, and one when large text leaves no room for two.
  return <nav aria-label={label} className="mb-6 grid grid-cols-[repeat(auto-fit,minmax(min(100%,max(8rem,30%)),1fr))] gap-x-4 gap-y-1">
    {topics.map(({ id, title }) => <Link key={id} to={{ hash: '#' + id }}
      className="flex min-h-[44px] items-center justify-between gap-2 rounded-sm py-2 text-sm font-medium text-muted hover:text-primary">
      {title}<ChevronRight size={14} className="shrink-0" aria-hidden="true" />
    </Link>)}
  </nav>;
}

export function AppVersion({ className }: { className?: string }) {
  return <p className={`text-xs text-muted ${className}`}>v{appVersion}</p>;
}

export function Spinner({ className = '' }: { className?: string }) {
  return <LoaderCircle size={16} aria-hidden="true" className={`shrink-0 motion-safe:animate-spin ${className}`} />;
}

type ButtonProps = ComponentPropsWithoutRef<'button'> & { variant?: string; pending?: boolean };

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({
  variant, className = '', type = 'button', pending, children, ...props
}, ref) {
  return <button ref={ref} type={type} className={`button ${variant || 'primary'} ${className}`}
    data-pending={pending || undefined} aria-busy={pending || undefined} {...props}>
    {children}
    {pending && <Spinner className="pending-spinner" />}
  </button>;
});

type AvatarProps = { displayName: string; photoUrl?: string | null; className?: string; lazy?: boolean };

export function Avatar({ displayName, photoUrl, className = '', lazy = false }: AvatarProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  return (
    <span className={`avatar ${className}`} aria-hidden="true">
      {photoUrl && photoUrl !== failedUrl
        ? <img crossOrigin={isAndroid && photoUrl.startsWith('/api/') ? 'use-credentials' : undefined}
          src={urls.photo(photoUrl)} alt="" loading={lazy ? 'lazy' : undefined} onError={() => setFailedUrl(photoUrl)} />
        : displayName.trim().split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0]?.toUpperCase()).join('')}
    </span>
  );
}

type IntroProps = { title: string; children?: ReactNode; summary?: ReactNode };

export function Intro({ title, children, summary }: IntroProps) {
  useEffect(() => {
    document.title = `${title} · Virtue Crew`;
  }, [title]);
  return (
    <section className="intro">
      <h1>{title}</h1>
      {summary && <p className="subtitle">{summary}</p>}
      {children}
    </section>
  );
}

type FieldProps = { label: ReactNode; optional?: boolean; hint?: ReactNode } & (
  ({ as?: 'input' } & ComponentPropsWithoutRef<'input'>) |
  ({ as: 'textarea' } & ComponentPropsWithoutRef<'textarea'>) |
  ({ as: 'select' } & ComponentPropsWithoutRef<'select'>)
);

export function Field({ label, optional, hint, ...control }: FieldProps) {
  const id = useId();
  const [passwordVisible, setPasswordVisible] = useState(false);
  const description = { 'aria-labelledby': `${id}-label`, 'aria-describedby': hint ? id : undefined };
  const labelContent = <span><span id={`${id}-label`}>{label}</span>{optional && <span className="optional">Optional</span>}</span>;
  const hintContent = hint && <span id={id} className="hint">{hint}</span>;
  let input;
  if (control.as === 'textarea') {
    const { as, ...props } = control;
    input = <textarea {...props} {...description} />;
  } else if (control.as === 'select') {
    const { as, ...props } = control;
    input = <select className="control" {...props} {...description} />;
  } else {
    const { as, ...props } = control;
    if (props.type === 'password') {
      const inputId = props.id ?? `${id}-input`;
      return (
        <div className="field">
          <label htmlFor={inputId}>{labelContent}</label>
          <div className="password-control">
            <input {...props} {...description} id={inputId} type={passwordVisible ? 'text' : 'password'}
              autoCapitalize="none" autoCorrect="off" spellCheck={false} />
            <Button variant="password-toggle" aria-controls={inputId} disabled={props.disabled}
              onClick={() => setPasswordVisible((visible) => !visible)}>
              {passwordVisible ? <EyeOff size={20} aria-hidden="true" /> : <Eye size={20} aria-hidden="true" />}
              <span className="sr-only">{passwordVisible ? 'Hide' : 'Show'} {typeof label === 'string' ? label.toLowerCase() : 'password'}</span>
            </Button>
          </div>
          {hintContent}
        </div>
      );
    }
    input = <input {...props} {...description} />;
  }
  return (
    <label className="field">
      {labelContent}
      {input}
      {hintContent}
    </label>
  );
}

type SettingProps = {
  title: ReactNode; description?: ReactNode; checked: boolean;
  onCheckedChange: (checked: boolean) => void; disabled?: boolean; busy?: boolean; pending?: boolean;
};

export function Setting({ title, description, checked, onCheckedChange, disabled, busy, pending }: SettingProps) {
  const id = useId();
  return (
    <div className="setting">
      <label htmlFor={id}>
        <strong id={`${id}-label`}>{title}</strong>
        {description && <span id={`${id}-help`}>{description}</span>}
      </label>
      <Switch.Root id={id} checked={checked} disabled={disabled} aria-disabled={busy || undefined}
        aria-busy={pending || undefined} onCheckedChange={busy ? undefined : onCheckedChange}
        aria-labelledby={`${id}-label`} aria-describedby={description ? `${id}-help` : undefined} className="switch">
        <Switch.Thumb className="switch-thumb" />
        {pending && <Spinner className="pending-spinner" />}
      </Switch.Root>
    </div>
  );
}

type ActionFeedback = { pending: boolean; feedback: string; error: string };

export function Feedback({ action, className = '' }: { action: ActionFeedback; className?: string }) {
  return <p className={`feedback ${action.error ? 'text-error' : ''} ${className}`} role="status">
    {action.error || action.feedback}
  </p>;
}

type SaveNotice = { message: string; id: number };

export function useSaveToast() {
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const showSaveSuccess = useCallback((message: string) => {
    setNotice(previous => ({ message, id: (previous?.id ?? 0) + 1 }));
  }, []);
  const onDismiss = useCallback((notice: SaveNotice) => {
    setNotice(current => current === notice ? null : current);
  }, []);
  return { notice, showSaveSuccess, onDismiss, setNotice };
}

export function SaveToast({ notice, onDismiss, aboveBottomActions }: {
  notice: SaveNotice | null; onDismiss: (notice: SaveNotice) => void; aboveBottomActions?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const countdown = useRef<{ notice: SaveNotice; remaining: number }>();
  const paused = hovered || focused;

  useEffect(() => {
    if (!notice || paused) return;
    if (countdown.current?.notice !== notice) countdown.current = { notice, remaining: 5000 };
    const timer = countdown.current;
    const started = performance.now();
    const timeout = window.setTimeout(() => onDismiss(notice), timer.remaining);
    return () => {
      window.clearTimeout(timeout);
      timer.remaining -= performance.now() - started;
    };
  }, [notice, onDismiss, paused]);

  return <div className={notice ? `save-toast${aboveBottomActions ? ' above-bottom-actions' : ''}` : undefined}
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}>
    <div role="status">
      {notice && <span key={notice.id} className="flex items-center gap-2">
        <Check size={16} className="shrink-0 text-primary" aria-hidden="true" />
        {notice.message}
      </span>}
    </div>
    {notice && <Button variant="quiet icon" className="border-0" aria-label="Dismiss notification"
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      onClick={() => {
        setHovered(false);
        setFocused(false);
        onDismiss(notice);
      }}>
      <X size={16} aria-hidden="true" />
    </Button>}
  </div>;
}

export function Loading() {
  return <p className="mt-6 flex items-center text-muted" role="status"><Spinner /><span className="sr-only">Loading…</span></p>;
}

export function RequestError({ children, onRetry, pending }: { children: ReactNode; onRetry?: () => void; pending?: boolean }) {
  return (
    <div className="panel mt-5">
      <p className="text-error" role="alert">{children}</p>
      {onRetry && <Button variant="quiet" className="mt-3" disabled={pending} pending={pending} onClick={onRetry}>Try again</Button>}
    </div>
  );
}

export type ConfirmActionProps = {
  children: ReactNode;
  title: string;
  description: ReactNode;
  fields?: ReactNode;
  onConfirm: () => void;
  action: Pick<ActionFeedback, 'pending'>;
  disabled?: boolean;
  triggerLabel?: string;
  variant?: string;
  confirmLabel?: string;
  confirmVariant?: string;
  cancelLabel?: string;
  pending?: boolean;
  // Where focus goes on close when the trigger is no longer showing.
  returnFocus?: RefObject<HTMLElement>;
};

export function ConfirmAction({
  children, title, description, fields, onConfirm, action, disabled, triggerLabel, variant = 'quiet',
  confirmLabel = title, confirmVariant, cancelLabel = 'Cancel', pending = action.pending, returnFocus,
}: ConfirmActionProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [container, setContainer] = useState<HTMLDialogElement | undefined>();
  const viewportRef = useDialogViewport();
  return (
    <AlertDialog.Root onOpenChange={open => {
      // Native modal dialogs sit above portals mounted on the page body.
      if (open) setContainer(trigger.current?.closest('dialog') ?? undefined);
    }}>
      <AlertDialog.Trigger asChild>
        <Button ref={trigger} variant={variant} disabled={disabled || action.pending} pending={pending}
          aria-label={triggerLabel} title={triggerLabel}>{children}</Button>
      </AlertDialog.Trigger>
      <AlertDialog.Portal container={container}>
        <AlertDialog.Overlay className="dialog-overlay" />
        <AlertDialog.Content ref={fields ? viewportRef : undefined} className={`dialog${fields ? ' form-dialog' : ''}`}
          onCloseAutoFocus={returnFocus && (event => {
            event.preventDefault();
            returnFocus.current?.focus();
          })}>
          <AlertDialog.Title asChild><h2>{title}</h2></AlertDialog.Title>
          <AlertDialog.Description className="subtitle">{description}</AlertDialog.Description>
          {fields && <div className="mt-4">{fields}</div>}
          <div className="dialog-actions">
            <AlertDialog.Cancel asChild><Button variant="quiet">{cancelLabel}</Button></AlertDialog.Cancel>
            <AlertDialog.Action asChild><Button variant={confirmVariant} onClick={onConfirm}>{confirmLabel}</Button></AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

type CopyLinkProps = { label: string; url: string; message?: string; autoFocus?: boolean; rows?: number; onCopied: (message: string) => void };

export function CopyLink({ label, url, message, autoFocus, rows, onCopied }: CopyLinkProps) {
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
          onFocus={(event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => event.target.select()} />
        <Button variant="quiet" disabled={action.pending} pending={action.pending} onClick={() => action.run(async () => {
          if (navigator.clipboard?.writeText) {
            try {
              await navigator.clipboard.writeText(value);
              onCopied(`${copyItem} copied.`);
              return;
            } catch {
              // Older or embedded browsers can require a selected field.
            }
          }
          const field = document.getElementById(id);
          if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.select();
          if (!document.execCommand('copy')) throw new Error(`Select the ${copyItem.toLowerCase()} and copy it manually.`);
          onCopied(`${copyItem} copied.`);
        })}>Copy {copyItem.toLowerCase()}</Button>
      </div>
      <Feedback action={action} />
    </>
  );
}

const relativeListeners = new Set<() => void>();
let relativeTimer: ReturnType<typeof setInterval> | undefined;
let relativeNow = Date.now();

function refreshRelativeTime() {
  relativeNow = Date.now();
  for (const notify of relativeListeners) notify();
}

function handleRelativeVisibility() {
  if (!document.hidden) refreshRelativeTime();
}

function subscribeRelativeTime(listener: () => void) {
  relativeListeners.add(listener);
  if (relativeListeners.size === 1) {
    relativeNow = Date.now();
    relativeTimer = setInterval(refreshRelativeTime, 60_000);
    document.addEventListener('visibilitychange', handleRelativeVisibility);
    window.addEventListener(nativeResume, refreshRelativeTime);
  }
  return () => {
    relativeListeners.delete(listener);
    if (relativeListeners.size === 0) {
      if (relativeTimer !== undefined) {
        clearInterval(relativeTimer);
        relativeTimer = undefined;
      }
      document.removeEventListener('visibilitychange', handleRelativeVisibility);
      window.removeEventListener(nativeResume, refreshRelativeTime);
    }
  };
}

export function RelativeTime({ instant }: { instant: string | number | Date }) {
  const now = useSyncExternalStore(subscribeRelativeTime, () => relativeNow);
  const date = new Date(instant);
  const current = +date > now ? Date.now() : now;
  return <time dateTime={date.toISOString()} title={localTimestamp(date)}>{relativeTime(date, new Date(current))}</time>;
}
