import { DateTime } from 'luxon';

export const formatEmailTimestamp = (date: Date) =>
  DateTime.fromJSDate(date).toUTC().toFormat("d LLL yyyy, HH:mm 'UTC'");
