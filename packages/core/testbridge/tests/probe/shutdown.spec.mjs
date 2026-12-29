import { ProbeService } from './probe.mjs';

const never = () => new Promise(() => {});

it('lets the worker exit while tasks, timers and streams are pending', () => {
  const watch = async function* () {
    yield 'a';
    await never();
  };
  const sut = new ProbeService({ load: never, closed: () => {}, watch });
  void sut.waitFor(1_000_000);
  void sut.heartbeats(10_000, 2);
  void sut.load('a');
  void sut.firstWatched(2);
  void sut.untilAborted(new AbortController().signal);
  expect(sut.pages(['a']).next()).toBeInstanceOf(Promise);
});
