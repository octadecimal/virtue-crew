import { useRef, type Ref } from 'react';
import { ConfirmAction, type ConfirmActionProps } from './ui';

export const moderationReasons = {
  other: 'Other',
  abuse: 'Abuse',
  impersonation: 'Impersonation',
  account_request: 'Account request',
};

export function ModerationReason({ inputRef }: { inputRef: Ref<HTMLSelectElement> }) {
  return (
    <label className="field">
      <span>Reason</span>
      <select ref={inputRef} name="reason" className="control" defaultValue="other">
        {Object.entries(moderationReasons).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  );
}

type ConfirmModerationProps = Omit<ConfirmActionProps, 'fields' | 'onConfirm'> & {
  recordReason?: boolean;
  onConfirm: (reason?: string) => void;
};

export function ConfirmModeration({ recordReason = true, onConfirm, ...props }: ConfirmModerationProps) {
  const reason = useRef<HTMLSelectElement>(null);
  return <ConfirmAction {...props} fields={recordReason && <ModerationReason inputRef={reason} />}
    onConfirm={() => onConfirm(reason.current?.value)} />;
}
