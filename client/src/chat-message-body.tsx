import { memo } from 'react';
import { Link } from 'react-router-dom';
import Markdown, { type Components } from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import { remarkChatMentions, type ChatMention, type MentionToken } from '../../server/src/chat-markdown.mts';
import { publicWebsite } from './native-urls';

type Props = { body: string; mentions?: ChatMention[] };

const publicHostname = new URL(publicWebsite).hostname;
const barePublicHostname = publicHostname.replace(/^www\./, '');

const components: Components = {
  a: ({ children, href, node, title }) => {
    if (node?.properties.dataChatMention && href) return <Link className="chat-mention text-link" to={href}>{children}</Link>;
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

export const ChatMessageBody = memo(function ChatMessageBody({ body, mentions }: Props) {
  const spans = new Map(mentions?.map(mention => [mention.start, mention]));
  return <div className="chat-markdown">
    <Markdown skipHtml disallowedElements={['img']} components={components} remarkPlugins={[
      [remarkChatMentions, ({ start, end }: MentionToken) => {
        const span = spans.get(start);
        if (span?.end !== end) return undefined;
        const children = [{ type: 'text' as const, value: body.slice(start, end) }];
        return span.memberId === null
          ? { type: 'strong', children, data: { hProperties: { className: ['chat-mention'] } } }
          : { type: 'link', url: `/crew/${span.memberId}`, children, data: { hProperties: { dataChatMention: true } } };
      }],
      remarkBreaks,
    ]}>{body}</Markdown>
  </div>;
}, (previous, next) => {
  if (previous.body !== next.body) return false;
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
