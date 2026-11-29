import type { Report } from './entities/report.entity.js';

/** A command making a request only the server itself may, with the api
 * container's own Node: its image has no curl. Prints the status. */
function internalCommand(method: 'POST' | 'DELETE', path: string): string {
  return `  docker compose exec api node -e "fetch('http://127.0.0.1:3000/internal/${path}', { method: '${method}' }).then((r) => console.log(r.status))"`;
}

/** The email a report sends to the support address: everything needed to
 * judge it, and how to act on it from the server. Pure, tested alone. */
export function reportEmail(
  report: Report,
  reporter: string,
  reported: string,
): { subject: string; text: string } {
  const lines = [
    `${reporter} reported ${reported} for ${report.reason}.`,
    report.details ? `What they said: ${report.details}` : null,
    report.gameId ? `Game: ${report.gameId}` : null,
    report.messageText !== null
      ? `The message (${report.messageId}): "${report.messageText}"`
      : null,
    `Report ${report.id}, ${report.createdAt.toISOString()}.`,
    [
      'To act, on the server:',
      internalCommand('POST', `users/${reported}/suspend`),
      report.messageId
        ? internalCommand(
            'DELETE',
            `${report.gameId ? 'game-chat' : 'direct-messages'}/${report.messageId}`,
          )
        : null,
      internalCommand('POST', `reports/${report.id}/resolve`),
    ]
      .filter(Boolean)
      .join('\n'),
  ];
  return {
    subject: `[cchess report] ${report.reason}: ${reported}`,
    text: lines.filter(Boolean).join('\n\n'),
  };
}
