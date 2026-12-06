import { ChevronRight, Link as LinkIcon } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useOutletContext } from 'react-router-dom';
import { topics } from './help-content';
import { matchesFaq } from './help-search';
import { useAction } from './api';
import type { AppContext } from './app-types';
import { urls } from './native';
import { Button, Feedback } from './ui';


export function Help() {
  const { key } = useLocation();
  const [search, setSearch] = useState({ key, query: '', filter: '' });
  // Navigation must reveal its hash target on the first render, before the shell scrolls to it.
  const query = search.key === key ? search.query : '';
  const filter = search.key === key ? search.filter : '';
  useEffect(() => {
    if (query === filter) return;
    const timer = setTimeout(() => setSearch(current => current.key === key && current.query === query
      ? { ...current, filter: query } : current), 200);
    return () => clearTimeout(timer);
  }, [key, query, filter]);
  const visibleTopics = topics.map(topic => ({ ...topic,
    questions: topic.questions.filter(([, question, answer]) => matchesFaq(question, answer, filter)),
  })).filter(topic => topic.questions.length);
  return <>
    <div className="mb-6">
      <label htmlFor="faq-search" className="mb-2 block text-sm font-semibold">Search FAQs</label>
      <div className="flex gap-2">
        <input id="faq-search" type="search" value={query} className="min-w-0 flex-1" onChange={event => {
          const value = event.target.value;
          setSearch({ key, query: value, filter: value ? filter : '' });
        }} />
        {query && <Button onClick={() => setSearch({ key, query: '', filter: '' })}>Clear search</Button>}
      </div>
    </div>
    <nav aria-label="Help topics" className="mb-6 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
      {visibleTopics.map(({ id, title }) => <Link key={id} to={{ hash: '#' + id }}
        className="flex min-h-[44px] items-center justify-between gap-2 rounded-sm py-2 text-sm font-medium text-muted hover:text-primary">
        {title}<ChevronRight size={14} className="shrink-0" aria-hidden="true" />
      </Link>)}
    </nav>
    {!visibleTopics.length && <p role="status" className="text-sm text-muted">No FAQs match your search.</p>}
    <div className="grid gap-4">
      {visibleTopics.map(({ id, title, questions }) => (
        <section className="panel" key={id} aria-labelledby={id}>
          <h2 id={id} tabIndex={-1} className="mb-1 scroll-mt-4">{title}</h2>
          <div className="divide-y divide-border">
            {questions.map(([id, question, answer]) => <HelpQuestion key={id} id={id} question={question} answer={answer} />)}
          </div>
        </section>
      ))}
    </div>
  </>;
}

function HelpQuestion({ id, question, answer }: { id: string; question: string; answer: ReactNode }) {
  const navigate = useNavigate();
  const { showSaveSuccess } = useOutletContext<AppContext>();
  const copyLink = useAction();

  return <div className="flex items-start gap-1">
    <details className="min-w-0 flex-1">
      <summary id={id} className="cursor-pointer scroll-mt-4 rounded-sm py-3 font-semibold hover:text-primary">{question}</summary>
      <div className="space-y-2 pb-3 text-sm leading-relaxed text-muted">
        {answer}
        <Feedback action={copyLink} className="empty:hidden" />
      </div>
    </details>
    <Button variant="icon" className="size-[44px] shrink-0"
      title="Copy link" aria-label={`Copy link to ${question}`} disabled={copyLink.pending} pending={copyLink.pending}
      onClick={() => copyLink.run(async () => {
        const path = `/help#${id}`;
        navigate(path);
        try {
          await navigator.clipboard.writeText(urls.share(path));
        } catch {
          throw new Error('Could not copy the link. Copy the URL from your browser’s address bar.');
        }
        showSaveSuccess('Link copied.');
      })}>
      <LinkIcon size={15} aria-hidden="true" />
    </Button>
  </div>;
}
