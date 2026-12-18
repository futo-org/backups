import { jest } from '@jest/globals';
export const init = jest.fn();
export const backup = jest.fn();
export const restore = jest.fn();
export const snapshots = jest.fn();
export const stats = jest.fn();
export const forget = jest.fn();
export const ls = jest.fn();
export const keyList = jest.fn();
export const prune = jest.fn();
export const unlock = jest.fn();
export const version = Promise.resolve({ version: '0.0.0' });
export const features = jest.fn(() => ({ walkConcurrency: false, iexcludeScopedGlob: false, gracefulStop: false }));

export class TryParseError extends Error {
  error: unknown[] | string = [];
}

export class ResticBackupCommandCouldNotReadSourceDataError extends TryParseError {}
export class ResticWrongPasswordError extends TryParseError {}
export class ResticRepositoryDoesNotExistError extends TryParseError {}
export class ResticInterruptedError extends TryParseError {}
