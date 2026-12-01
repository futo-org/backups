import { toastManager } from '@immich/ui';

const tryParse = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

export const errorMessage = (error: unknown, fallback: string) => {
  const data = (error as { data?: unknown } | undefined)?.data;
  const raw = typeof data === 'string' ? tryParse(data) : data;
  if (raw && typeof raw === 'object' && 'message' in raw) {
    const message = (raw as { message?: unknown }).message;
    if (typeof message === 'string' && message.length > 0) {
      return message;
    }
    if (Array.isArray(message)) {
      return message.join(', ');
    }
  }
  return fallback;
};

export const handleError = (error: unknown, fallback: string) => {
  console.error(error);
  toastManager.danger(errorMessage(error, fallback));
};
