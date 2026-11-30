import { useRef } from 'react';
import { ConfirmAction } from './ui.jsx';

export const moderationReasons = {
  other: 'Other',
  abuse: 'Abuse',
  impersonation: 'Impersonation',
  account_request: 'Account request',
};

export function ModerationReason({ inputRef }) {
  return (
    <label className="field">
      <span>Reason</span>
      <select ref={inputRef} name="reason" className="control" defaultValue="other">
        {Object.entries(moderationReasons).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  );
}

export function ConfirmModeration({ recordReason = true, onConfirm, ...props }) {
  const reason = useRef(null);
  return <ConfirmAction {...props} fields={recordReason && <ModerationReason inputRef={reason} />}
    onConfirm={() => onConfirm(reason.current?.value)} />;
}
