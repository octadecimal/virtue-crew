import { memo, useMemo } from 'react';
import { Link } from 'react-router-dom';
import Markdown, { type Components } from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import { remarkChatMentions, type ChatMention, type MentionToken } from '../../server/src/chat-markdown.mts';
import { publicWebsite } from './native-urls';

export type ChatProfileTrigger = { id: number; displayName: string; trigger: HTMLButtonElement };
type Props = { body: string; mentions?: ChatMention[]; onMention: (member: ChatProfileTrigger) => void };

const publicHostname = new URL(publicWebsite).hostname;
const barePublicHostname = publicHostname.replace(/^www\./, '');

const linkComponents: Components = {
  a: ({ children, href, title }) => {
    try {
      const origin = window.location.origin;
      const rootRelative = /^\/(?![\/\\])/.test(href ?? '');
      const url = new URL(href ?? '', rootRelative ? origin : undefined);
      if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) {
        if (rootRelative && url.origin !== origin) return <>{children}</>;
        if (url.origin === origin || (!url.port && (url.hostname === publicHostname || url.hostname === barePublicHostname))) {
          // A double slash becomes a network-path reference when the origin is removed.
          if (url.pathname.startsWith('//')) return <>{children}</>;
          return <Link className="text-link" to={url.pathname + url.search + url.hash} title={title}>{children}</Link>;
        }
        return <a className="text-link" href={url.href} title={title} target="_blank" rel="noopener noreferrer">{children}</a>;
      }
    } catch { /* Render unsupported URLs as text. */ }
    return <>{children}</>;
  },
};

export const ChatMessageBody = memo(function ChatMessageBody({ body, mentions, onMention }: Props) {
  const components = useMemo<Components>(() => ({
    ...linkComponents,
    button: ({ children, node }) => {
      const id = node?.properties.dataChatMentionMemberId;
      if (typeof id !== 'number') return <>{children}</>;
      return <button type="button" className="chat-mention text-link rounded-sm" aria-haspopup="dialog"
        onClick={({ currentTarget: trigger }) => onMention({ id, displayName: trigger.textContent ?? '', trigger })}>
        {children}
      </button>;
    },
  }), [onMention]);
  const spans = new Map(mentions?.map(mention => [mention.start, mention]));
  return <div className="chat-markdown">
    <Markdown skipHtml disallowedElements={['img']} components={components} remarkPlugins={[
      [remarkChatMentions, ({ start, end }: MentionToken) => {
        const span = spans.get(start);
        if (span?.end !== end) return undefined;
        const children = [{ type: 'text' as const, value: body.slice(start, end) }];
        return span.memberId === null
          ? { type: 'strong', children, data: { hProperties: { className: ['chat-mention'] } } }
          : { type: 'strong', children, data: { hName: 'button', hProperties: { dataChatMentionMemberId: span.memberId } } };
      }],
      remarkBreaks,
    ]}>{body}</Markdown>
  </div>;
}, (previous, next) => {
  if (previous.body !== next.body || previous.onMention !== next.onMention) return false;
  if (previous.mentions === next.mentions) return true;
  return (previous.mentions?.length ?? 0) === (next.mentions?.length ?? 0)
    && (previous.mentions ?? []).every(({ start, end, memberId }, index) => {
      const mention = next.mentions?.[index];
      return mention?.start === start && mention.end === end && mention.memberId === memberId;
    });
});

export const ChatMessagePreview = memo(function ChatMessagePreview({ body, literal }: { body: string; literal?: boolean }) {
  return <span className="chat-conversation-preview">
    {literal ? body : <Markdown skipHtml unwrapDisallowed allowedElements={['strong', 'em', 'code', 'br']}
      components={{ br: () => <> </> }} remarkPlugins={[[remarkChatMentions, () => undefined]]}>{body}</Markdown>}
  </span>;
});
