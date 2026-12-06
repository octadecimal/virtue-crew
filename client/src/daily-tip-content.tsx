import { Link } from 'react-router-dom';
import { dailyTips } from './daily-tips';

export function TipContent({ tip }: { tip: typeof dailyTips[number] }) {
  return <>
    <p className="mt-1 text-sm leading-relaxed">{tip.body}</p>
    {tip === dailyTips[0] && <details className="mt-2 text-sm">
      <summary className="cursor-pointer font-semibold">Install instructions</summary>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        <li><strong>iPhone or iPad:</strong> In Safari, tap Share, then Add to Home Screen. Leave Open as Web App on if offered, then tap Add.</li>
        <li><strong>Android:</strong> In Chrome, open the three-dot menu and choose Install and create shortcut or Add to Home Screen.</li>
      </ul>
      <p className="mt-1">Open the installed icon, then set up <Link className="text-link" to="/profile#notifications">notifications</Link> on this device.</p>
    </details>}
    {tip === dailyTips[17] && <Link className="text-link mt-2 mr-4 inline-block text-sm font-semibold" to="/crew/my-reminders">Open My Reminders</Link>}
    <Link className="text-link mt-2 inline-block text-sm font-semibold" to={tip.href}>{tip.link}</Link>
  </>;
}
