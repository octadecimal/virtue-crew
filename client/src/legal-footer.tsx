import { Link } from 'react-router-dom';
import { isAndroid, urls } from './native';

export function PolicyLink({ path, children, separate = false }: { path: '/terms' | '/privacy'; children: string; separate?: boolean }) {
  return separate ? <a href={isAndroid ? urls.share(path) : path} target="_blank" rel="noopener" className="text-link">{children}</a>
    : <Link to={path}>{children}</Link>;
}

export function LegalFooter({ separate = false }: { separate?: boolean }) {
  return <footer className="legal-footer" role="contentinfo">
    <span>© {new Date().getFullYear()} Virtue Crew contributors</span>
    <nav aria-label="Legal information">
      <PolicyLink path="/terms" separate={separate}>Terms of service</PolicyLink>
      <PolicyLink path="/privacy" separate={separate}>Privacy policy</PolicyLink>
    </nav>
  </footer>;
}
