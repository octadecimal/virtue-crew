import { Link as LinkIcon, Search, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useOutletContext } from 'react-router-dom';
import { topics } from './help-content';
import { matchesFaq } from './help-search';
import { useAction } from './api';
import type { AppContext } from './app-types';
import { urls } from './native';
import { Button, Feedback, TopicNavigation } from './ui';


export function Help() {
  const { key } = useLocation();
  const searchInput = useRef<HTMLInputElement>(null);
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
      <div className="relative">
        <Search size={18} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
        <input ref={searchInput} id="faq-search" type="search" value={query} placeholder="Search questions and answers"
          className="control faq-search-input" onChange={event => {
            const value = event.target.value;
            setSearch({ key, query: value, filter: value ? filter : '' });
          }} />
        {query && <Button variant="icon" aria-label="Clear search" title="Clear search"
          className="absolute right-0 top-1/2 size-[44px] min-h-[44px] -translate-y-1/2 px-0 text-muted"
          onClick={() => { setSearch({ key, query: '', filter: '' }); searchInput.current?.focus(); }}>
          <X size={18} aria-hidden="true" />
        </Button>}
      </div>
    </div>
    <TopicNavigation label="Help topics" topics={visibleTopics} />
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
      <div className="space-y-2 pb-3 text-base leading-relaxed text-muted">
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
