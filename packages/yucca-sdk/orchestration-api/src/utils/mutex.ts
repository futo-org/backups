const untilAborted = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    signal.throwIfAborted();
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

export class Mutex {
  private tail = Promise.resolve();

  async acquire(signal?: AbortSignal): Promise<() => void> {
    const previous = this.tail;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    this.tail = previous.then(() => released);
    try {
      await (signal ? Promise.race([previous, untilAborted(signal)]) : previous);
    } catch (error) {
      release();
      throw error;
    }
    return release;
  }
}
