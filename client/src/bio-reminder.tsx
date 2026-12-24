import { X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from './ui';

export function BioReminder({ onDismiss }: { onDismiss: () => void }) {
  return (
    <section className="contextual-reminder" aria-label="Add a bio">
      <p className="text-muted">Help your crew get to know you. <Link to="/profile#about" className="text-link">Add a bio in Profile</Link></p>
      <Button variant="quiet icon" aria-label="Dismiss bio reminder" onClick={onDismiss}><X size={17} aria-hidden="true" /></Button>
    </section>
  );
}
