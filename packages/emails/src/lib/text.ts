export const keepTogether = (text: string) => text.replaceAll(' ', ' ');

export const retentionSentence = ({ keptUntil, deletedBy }: { keptUntil: string; deletedBy: string }) =>
  `Your data is kept until at least ${keepTogether(keptUntil)}. After that we can delete it at any time, and it is deleted by ${keepTogether(deletedBy)} at the latest.`;

export const countBackups = (backups: number) => (backups === 1 ? '1 backup' : `${backups} backups`);

export const billingReminderHeadline = (daysLeft: number, startsAt: string) =>
  daysLeft <= 1
    ? `Action needed: your backups stop on ${startsAt} at 00:00 UTC`
    : `Action needed: your backups stop in ${daysLeft} days`;
