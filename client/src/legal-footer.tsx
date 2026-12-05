import { Link } from 'react-router-dom';

export function LegalFooter() {
  return <footer className="legal-footer" role="contentinfo">
    <span>© {new Date().getFullYear()} Virtue Crew contributors</span>
    <nav aria-label="Legal information">
      <Link to="/terms">Terms of service</Link>
      <Link to="/privacy">Privacy policy</Link>
    </nav>
  </footer>;
}
