import { useRef, type Ref } from 'react';
import { ConfirmAction, type ConfirmActionProps } from './ui';

export const reportEvidence = 'Crew administrators receive a copy of this one message, including its text, any photo or poll options, the sender and time, your name, and any reason you enter. For private messages, this shares only the selected message. Reports are kept for 90 days, even if the message or an account is deleted.';
export const meetupPhotoReportEvidence = 'Crew administrators receive this photo, the meetup title, the uploader’s name and upload time, your name, and any reason you enter. Reports are kept for 90 days, even if the photo, meetup, or an account is deleted.';

export const moderationReasons = {
  other: 'Other',
  abuse: 'Abuse',
  impersonation: 'Impersonation',
  account_request: 'Account request',
};

export function ModerationReason({ inputRef, label = 'Reason' }: { inputRef: Ref<HTMLSelectElement>; label?: string }) {
  return (
    <label className="field">
      <span>{label}</span>
      <select ref={inputRef} name="reason" className="control" defaultValue="other">
        {Object.entries(moderationReasons).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  );
}

type ConfirmModerationProps = Omit<ConfirmActionProps, 'fields' | 'onConfirm'> & {
  recordReason?: boolean;
  reasonLabel?: string;
  onConfirm: (reason?: string) => void;
};

export function ConfirmModeration({ recordReason = true, reasonLabel, onConfirm, ...props }: ConfirmModerationProps) {
  const reason = useRef<HTMLSelectElement>(null);
  return <ConfirmAction {...props} fields={recordReason && <ModerationReason inputRef={reason} label={reasonLabel} />}
    onConfirm={() => onConfirm(reason.current?.value)} />;
}
