import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { trimmed } from './input';

export type ChatPoll = {
  options: { id: number; label: string; count?: number }[];
  selectedOptionId: number | null;
  closedAt: number | null;
  revision: number;
  showResultsWhileOpen: boolean;
  totalVotes: number;
};

export function pollOptions(input: unknown) {
  if (!Array.isArray(input) || input.length < 2 || input.length > 6) {
    throw new BadRequestException('Choose two to six poll options.');
  }
  const options = input.map(option => trimmed(option, 'Poll option', 120));
  if (new Set(options.map(option => option.toLowerCase())).size !== options.length) {
    throw new BadRequestException('Poll options must be distinct.');
  }
  return options;
}

export async function chatPolls(db: EntityManager, messageIds: number[], viewerId: number) {
  const polls = new Map<number, ChatPoll>();
  if (messageIds.length === 0) return polls;
  const rows = await db.query<{
    messageId: number; optionsJson: string; closedAt: number | null; revision: number;
    optionId: number | null; count: number; selectedOptionId: number | null; showResultsWhileOpen: number;
  }[]>(`
    SELECT p.message_id AS messageId, p.options_json AS optionsJson, p.closed_at AS closedAt, p.revision,
      p.show_results_while_open AS showResultsWhileOpen, v.option_id AS optionId, COUNT(v.option_id) AS count,
      MAX(CASE WHEN v.member_id = ? THEN v.option_id END) AS selectedOptionId
    FROM chat_polls p LEFT JOIN chat_poll_votes v ON v.message_id = p.message_id
    WHERE p.message_id IN (${messageIds.map(() => '?').join(', ')})
    GROUP BY p.message_id, v.option_id
  `, [viewerId, ...messageIds]);
  for (const { messageId, optionsJson, closedAt, revision, optionId, count, selectedOptionId, showResultsWhileOpen } of rows) {
    const showCounts = Boolean(showResultsWhileOpen) || closedAt !== null;
    let poll = polls.get(messageId);
    if (!poll) {
      const options = (JSON.parse(optionsJson) as string[]).map((label, index) => ({ id: index + 1, label, ...(showCounts ? { count: 0 } : {}) }));
      polls.set(messageId, poll = {
        options, closedAt, revision, selectedOptionId: null, showResultsWhileOpen: Boolean(showResultsWhileOpen), totalVotes: 0,
      });
    }
    poll.totalVotes += count;
    if (showCounts && optionId !== null) poll.options[optionId - 1].count = count;
    if (selectedOptionId !== null) poll.selectedOptionId = selectedOptionId;
  }
  return polls;
}
