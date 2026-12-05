import type { Literal, Nodes, Parent, PhrasingContent, Root } from 'mdast';
import type { Extension as MdastExtension } from 'mdast-util-from-markdown';
import { gfmAutolinkLiteralFromMarkdown } from 'mdast-util-gfm-autolink-literal';
import { gfmAutolinkLiteral } from 'micromark-extension-gfm-autolink-literal';
import type { Extension as SyntaxExtension } from 'micromark-util-types';
import remarkParse from 'remark-parse';
import { unified, type Plugin } from 'unified';

export type ChatMention = { start: number; end: number; memberId: number | null };
export type MentionToken = Omit<ChatMention, 'memberId'> & { handle: string };
type ChatAt = Literal & { type: 'chatAt'; value: '@' };

declare module 'mdast' {
  interface PhrasingContentMap { chatAt: ChatAt }
  interface RootContentMap { chatAt: ChatAt }
}

declare module 'micromark-util-types' {
  interface TokenTypeMap { chatAt: 'chatAt' }
}

// Markdown can decode escapes and entities, so retain the parser's exact offset for each literal @.
const atSyntax: SyntaxExtension = {
  text: {
    64: {
      tokenize(effects, ok) {
        return code => {
          effects.enter('chatAt');
          effects.consume(code);
          effects.exit('chatAt');
          return ok;
        };
      },
    },
  },
};

const atNode: MdastExtension = {
  enter: { chatAt(token) { this.enter({ type: 'chatAt', value: '@' }, token); } },
  exit: { chatAt(token) { this.exit(token); } },
};

function rewriteMentions(parent: Parent, source: string, mention: (token: MentionToken) => PhrasingContent | undefined, visible = true) {
  const { children } = parent;
  for (let index = 0; index < children.length; index++) {
    const node = children[index];
    if (node.type !== 'chatAt') {
      if ('children' in node) rewriteMentions(node, source, mention, visible && node.type !== 'link' && node.type !== 'linkReference');
      continue;
    }
    children[index] = { type: 'text', value: '@', position: node.position };
    if (!visible) continue;
    const previous = children[index - 1];
    if (previous?.type === 'text' && !/[\s([{'"“‘]$/u.test(previous.value)) continue;
    const next = children[index + 1];
    const start = node.position?.start.offset;
    if (next?.type !== 'text' || start === undefined) continue;
    const followingAt = children[index + 2]?.type === 'chatAt' ? '@' : '';
    const match = /^[A-Za-z0-9_-]+(?![\p{L}\p{M}\p{N}_@-]|\.[\p{L}\p{M}\p{N}])/u.exec(next.value + followingAt);
    if (!match) continue;
    const end = start + 1 + match[0].length;
    if (source.slice(start, end) !== `@${match[0]}`) continue;
    const replacement = mention({ start, end, handle: match[0].toLowerCase() });
    if (replacement) {
      children[index] = replacement;
      next.value = next.value.slice(match[0].length);
    }
  }
}

export const remarkChatMentions: Plugin<[(token: MentionToken) => PhrasingContent | undefined], Root> = function (mention) {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(gfmAutolinkLiteral(), atSyntax);
  (data.fromMarkdownExtensions ??= []).push(gfmAutolinkLiteralFromMarkdown(), atNode);
  return (tree, file) => rewriteMentions(tree, String(file), mention);
};

export function markdownMentionTokens(body: string): MentionToken[] {
  const tokens: MentionToken[] = [];
  const parser = unified().use(remarkParse).use(remarkChatMentions, token => {
    tokens.push(token);
    return undefined;
  });
  parser.runSync(parser.parse(body), body);
  return tokens;
}

const plainTextParser = unified().use(remarkParse);

function plainText(node: Nodes): string {
  switch (node.type) {
    case 'text':
    case 'inlineCode':
    case 'code':
      return node.value;
    case 'image':
    case 'imageReference':
      return node.alt ?? '';
    case 'break':
      return ' ';
    case 'root':
    case 'blockquote':
    case 'list':
    case 'listItem':
      return node.children.map(plainText).join(' ');
    default:
      return 'children' in node ? node.children.map(plainText).join('') : '';
  }
}

export function markdownPlainText(body: string) {
  return plainText(plainTextParser.parse(body)).replace(/\s+/gu, ' ').trim();
}
