import { Link } from 'react-router-dom';
import { topics } from './help-content';

export const tipEntry = (tip: string) => topics.flatMap(topic => topic.questions).find(([id]) => id === tip);

export function TipContent({ tip, showHelpLink = true }: { tip: string; showHelpLink?: boolean }) {
  const entry = tipEntry(tip);
  if (!entry) return null;
  const [id, question, answer] = entry;
  return <>
    <h3 className={`mt-2${showHelpLink ? "" : " text-base font-semibold"}`}>{question}</h3>
    {id === 'install-app' ? <details className="mt-2 text-base">
      <summary className="cursor-pointer font-semibold">Install instructions</summary>
      <div className="tip-answer mt-1 space-y-2 leading-relaxed">{answer}</div>
    </details> : <div className="tip-answer mt-1 space-y-2 text-base leading-relaxed">{answer}</div>}
    {showHelpLink && <Link className="text-link mt-2 inline-block text-sm font-semibold" to={`/help#${id}`}>Read in Help</Link>}
  </>;
}
