import { handleError } from '$lib/utils/handle-error';

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

export class CursorList<T> {
  items = $state<T[]>([]);
  nextCursor = $state<string | null>(null);
  loading = $state(false);
  loaded = $state(false);

  constructor(
    private readonly fetchPage: (
      cursor: string | undefined,
    ) => Promise<CursorPage<T>>,
    private readonly errorMessage = 'Failed to load',
  ) {}

  get hasMore() {
    return this.nextCursor !== null;
  }

  async reload() {
    await this.fetch(undefined, true);
  }

  async more() {
    if (this.nextCursor) {
      await this.fetch(this.nextCursor, false);
    }
  }

  private async fetch(cursor: string | undefined, reset: boolean) {
    this.loading = true;
    try {
      const page = await this.fetchPage(cursor);
      this.items = reset ? page.items : [...this.items, ...page.items];
      this.nextCursor = page.nextCursor;
      this.loaded = true;
    } catch (error) {
      handleError(error, this.errorMessage);
    } finally {
      this.loading = false;
    }
  }
}
