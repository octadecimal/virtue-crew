import { X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from './ui';

export function SobrietyReminder({ onDismiss }: { onDismiss: () => void }) {
  return (
    <section className="contextual-reminder" aria-label="Add a sober date">
      <p className="text-muted">Let your crew celebrate your milestones. <Link to="/profile#privacy" className="text-link">Add a sober date in Profile</Link></p>
      <Button variant="quiet icon" aria-label="Dismiss sober date reminder" onClick={onDismiss}><X size={17} aria-hidden="true" /></Button>
    </section>
  );
}
