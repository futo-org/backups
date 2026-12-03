import { toastManager } from '@immich/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyToClipboard } from '$lib/utils/clipboard';

vi.mock('@immich/ui', () => ({
  toastManager: { success: vi.fn(), danger: vi.fn() },
}));

const fakeDocument = (copied: boolean) => {
  const textarea = {
    value: '',
    style: {},
    setAttribute: vi.fn(),
    select: vi.fn(),
    remove: vi.fn(),
  };
  const body = { append: vi.fn() };
  return {
    textarea,
    body,
    document: {
      body,
      activeElement: null,
      createElement: vi.fn(() => textarea),
      execCommand: vi.fn(() => copied),
    },
  };
};

describe('copyToClipboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses the async clipboard API when it is available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    await copyToClipboard('secret');

    expect(writeText).toHaveBeenCalledWith('secret');
    expect(toastManager.success).toHaveBeenCalledWith('Copied to clipboard');
  });

  it('falls back to a hidden textarea over plain HTTP', async () => {
    const fake = fakeDocument(true);
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('document', fake.document);

    await copyToClipboard('secret');

    expect(fake.textarea.value).toBe('secret');
    expect(fake.body.append).toHaveBeenCalledWith(fake.textarea);
    expect(fake.document.execCommand).toHaveBeenCalledWith('copy');
    expect(fake.textarea.remove).toHaveBeenCalled();
    expect(toastManager.success).toHaveBeenCalledWith('Copied to clipboard');
  });

  it('falls back when the async clipboard API rejects', async () => {
    const fake = fakeDocument(true);
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    vi.stubGlobal('document', fake.document);

    await copyToClipboard('secret');

    expect(fake.document.execCommand).toHaveBeenCalledWith('copy');
    expect(toastManager.success).toHaveBeenCalled();
  });

  it('tells the user to copy manually when every method fails', async () => {
    const fake = fakeDocument(false);
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('document', fake.document);

    await copyToClipboard('secret');

    expect(toastManager.success).not.toHaveBeenCalled();
    expect(toastManager.danger).toHaveBeenCalledWith(
      'Unable to copy to clipboard. Select the text and copy it manually.',
    );
  });

  it('shows the manual-copy message when the fallback throws', async () => {
    const fake = fakeDocument(true);
    fake.document.execCommand.mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('document', fake.document);

    await expect(copyToClipboard('secret')).resolves.toBeUndefined();

    expect(fake.textarea.remove).toHaveBeenCalled();
    expect(toastManager.success).not.toHaveBeenCalled();
    expect(toastManager.danger).toHaveBeenCalledWith(
      'Unable to copy to clipboard. Select the text and copy it manually.',
    );
  });
});
