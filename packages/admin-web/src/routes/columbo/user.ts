import { listUsers, type UserDto } from '$lib/api/fetch-client';

const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const PAGE_SIZE = '200';

export const resolveUserId = async (input: string): Promise<string> => {
  if (uuidPattern.test(input)) {
    return input;
  }
  const email = input.toLowerCase();
  const matches: UserDto[] = [];
  let cursor: string | undefined;
  do {
    const page = await listUsers({ q: input, limit: PAGE_SIZE, cursor });
    const exact = page.items.find((user) => user.email.toLowerCase() === email);
    if (exact) {
      return exact.id;
    }
    matches.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);

  if (matches.length === 1) {
    return matches[0].id;
  }
  throw new Error(
    matches.length === 0 ? `No user matches '${input}'` : `Several users match '${input}'; use the exact email or id`,
  );
};
