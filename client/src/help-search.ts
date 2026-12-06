import { Children, isValidElement, type ReactNode } from 'react';

function answerText(answer: ReactNode): string {
  return Children.toArray(answer).map(node => {
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    return isValidElement<{ children?: ReactNode }>(node) ? answerText(node.props.children) : '';
  }).join(' ');
}

export function matchesFaq(question: string, answer: ReactNode, query: string) {
  const text = `${question} ${answerText(answer)}`.replace(/\s+/g, ' ').toLowerCase();
  return text.includes(query.trim().replace(/\s+/g, ' ').toLowerCase());
}
