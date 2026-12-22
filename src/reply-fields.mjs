// Shared by both declarative template engines. Absent fields render as empty strings.
export const REPLY_FIELDS = Object.freeze([
  'reply', 'summary', 'question', 'conclusion', 'topic', 'replyStatus',
]);
