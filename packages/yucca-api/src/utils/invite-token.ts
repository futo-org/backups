import { randomBytes } from 'node:crypto';

export const generateInviteToken = (): string => randomBytes(18).toString('base64url');
