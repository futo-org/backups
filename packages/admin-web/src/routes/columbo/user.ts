import { listUsers } from '$lib/api/fetch-client';

const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export const resolveUserId = async (input: string): Promise<string> => {
  if (uuidPattern.test(input)) {
    return input;
  }
  const { items } = await listUsers({ q: input, limit: '10' });
  const exact = items.find((user) => user.email.toLowerCase() === input.toLowerCase());
  if (exact) {
    return exact.id;
  }
  if (items.length === 1) {
    return items[0].id;
  }
  throw new Error(
    items.length === 0 ? `No user matches '${input}'` : `Several users match '${input}'; use the exact email or id`,
  );
};
