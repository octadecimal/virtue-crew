import { Intro } from './ui';

const expenses = [
  ['Domain virtue-crew.com', '$0.93', '$11.17', 'Confirmed annual registration'],
  ['Google Cloud public IP', '$3.65', '$43.80', 'Full shared IP allocated here with Medspread'],
  ['Google Cloud server and disk', '$0', '$0', 'Within free tier'],
  ['Database, backups, bandwidth and monitoring', '$0 expected', '$0 expected', 'Within free allowances'],
  ['Daily video calls', '$0', '$0', 'Within allowance; first 10,000 participant-minutes monthly free'],
  ['Firebase push notifications', '$0', '$0', 'No-charge service'],
  ['DNS and HTTPS certificates', '$0 expected', '$0 expected', 'Existing configuration'],
  ['GitHub Pro', '$4', '$48', 'Account subscription'],
  ['GitHub Actions CI', '$17.51 projected', '$210.12 projected', 'November 2026 account-wide bill times twelve'],
] as const;

export function Expenses() {
  return (
    <article className="max-w-2xl">
      <Intro title="Virtue Crew expenses" summary="Estimated service costs in US dollars, as of December 5, 2026." />
      <div className="space-y-6">
        <section className="space-y-2" aria-labelledby="recurring-expenses">
          <h2 id="recurring-expenses" className="text-primary">Recurring expenses</h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] border-collapse text-left">
              <caption className="sr-only">Recurring expenses, monthly equivalents and annual estimates</caption>
              <thead>
                <tr className="border-b border-border">
                  <th scope="col" className="py-2 pr-4">Item</th>
                  <th scope="col" className="px-3 py-2 text-right">Monthly equivalent</th>
                  <th scope="col" className="px-3 py-2 text-right">Annual estimate</th>
                  <th scope="col" className="py-2 pl-3">Basis</th>
                </tr>
              </thead>
              <tbody>
                {expenses.map(([item, monthly, annual, basis]) => (
                  <tr key={item} className="border-b border-border align-top">
                    <th scope="row" className="py-2 pr-4 font-medium">{item}</th>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{monthly}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{annual}</td>
                    <td className="py-2 pl-3">{basis}</td>
                  </tr>
                ))}
                <tr className="font-semibold">
                  <th scope="row" className="py-2 pr-4">Total recurring</th>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">$26.09</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">$313.09</td>
                  <td className="py-2 pl-3">Includes all GitHub charges</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
        <section className="space-y-2" aria-labelledby="one-time-expenses">
          <h2 id="one-time-expenses" className="text-primary">One-time expense</h2>
          <p>Google Play developer registration: $25, paid December 2, 2026.</p>
          <p>First-year projection including registration: $338.09.</p>
        </section>
        <section className="space-y-2" aria-labelledby="expense-notes">
          <h2 id="expense-notes" className="text-primary">Notes</h2>
          <ul className="list-disc space-y-1 pl-5">
            <li>These figures are estimates, not a fixed bill.</li>
            <li>GitHub account-wide charges are not yet attributed specifically to Virtue Crew.</li>
            <li>The full shared server IP cost is allocated here.</li>
            <li>Monthly values are rounded.</li>
            <li>Labor, AI development subscriptions, and usage overages are excluded.</li>
          </ul>
        </section>
      </div>
    </article>
  );
}
