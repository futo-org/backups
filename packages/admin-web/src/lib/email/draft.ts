import type { EmailCategory } from '$lib/api/fetch-client';
import { emptyAudience, type Audience } from '$lib/email/audience';

export interface EmailDraft {
  category: EmailCategory | null;
  subject: string;
  preview: string;
  markdown: string;
  audience: Audience;
}

const KEY = 'admin-email-draft';

export const STARTER_MARKDOWN = `Hello {{name|there}},

Write your message here. **Markdown** is supported: _emphasis_, [links](https://futo.org), lists, quotes and tables.

[Call to action](https://docs.futo.cloud "button")

— The FUTO Backups team
`;

export const emptyDraft = (): EmailDraft => ({
  category: null,
  subject: '',
  preview: '',
  markdown: STARTER_MARKDOWN,
  audience: emptyAudience(),
});

export const loadDraft = (): EmailDraft | null => {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...emptyDraft(), ...(JSON.parse(raw) as Partial<EmailDraft>) } : null;
  } catch {
    return null;
  }
};

export const saveDraft = (draft: EmailDraft) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(draft));
  } catch {
    return;
  }
};

export const clearDraft = () => {
  try {
    localStorage.removeItem(KEY);
  } catch {
    return;
  }
};
