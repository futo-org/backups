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
  failed = $state(false);

  private generation = 0;
  private inFlight: Promise<void> | null = null;

  constructor(
    private readonly fetchPage: (cursor: string | undefined) => Promise<CursorPage<T>>,
    private readonly errorMessage = 'Failed to load',
  ) {}

  get hasMore() {
    return this.nextCursor !== null;
  }

  get pending() {
    return !this.loaded && !this.failed;
  }

  reload() {
    this.generation++;
    this.failed = false;
    this.inFlight = this.fetch(undefined, this.generation);
    return this.inFlight;
  }

  more() {
    if (!this.nextCursor || this.inFlight) {
      return this.inFlight ?? Promise.resolve();
    }
    this.inFlight = this.fetch(this.nextCursor, this.generation);
    return this.inFlight;
  }

  private async fetch(cursor: string | undefined, generation: number) {
    this.loading = true;
    try {
      const page = await this.fetchPage(cursor);
      if (generation !== this.generation) {
        return;
      }
      this.items = cursor === undefined ? page.items : [...this.items, ...page.items];
      this.nextCursor = page.nextCursor;
      this.loaded = true;
    } catch (error) {
      if (generation !== this.generation) {
        return;
      }
      if (!this.loaded) {
        this.failed = true;
      }
      handleError(error, this.errorMessage);
    } finally {
      if (generation === this.generation) {
        this.loading = false;
        this.inFlight = null;
      }
    }
  }
}
