const groupWindow = 5 * 60_000;

type Row = { kind?: string; senderId?: number; createdAt: number; replyTo?: unknown; poll?: unknown; startsGroup?: boolean };

/**
 * Whether a message shares the name and photo of the message above it. Only the author, the send
 * times and what sits between them count, so editing or deleting a message never regroups it.
 * Rows with a `kind` are system messages.
 */
export function joinsPreviousGroup(previous: Row | undefined, row: Row, afterNewMessagesLine: boolean) {
  return previous !== undefined && !afterNewMessagesLine && !previous.kind && !row.kind
    && previous.senderId === row.senderId && !row.replyTo && !row.poll && !row.startsGroup
    && row.createdAt - previous.createdAt <= groupWindow
    && new Date(row.createdAt).toDateString() === new Date(previous.createdAt).toDateString();
}

/** Whether a message is the last of its group, so the next row starts a new one. */
export function endsGroup(row: Row, next: Row | undefined, beforeNewMessagesLine: boolean) {
  return next === undefined || !joinsPreviousGroup(row, next, beforeNewMessagesLine);
}
