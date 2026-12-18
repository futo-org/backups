using System.Text;

using Microsoft.Win32.SafeHandles;

namespace FutoBackups.Linux.Platform.Helper;

internal sealed class BackupOutput
{
    private const int PollMilliseconds = 500;
    private const int ChunkBytes = 16384;

    private readonly TaskCompletionSource failed = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly SafeFileHandle stdoutReader;
    private readonly SafeFileHandle stderrReader;
    private Exception? failure;
    private bool closed;

    public BackupOutput(Action<string> onStdoutLine, Action<string> onStderrLine)
    {
        var stdout = Descriptors.OpenOutputChannel();
        (SafeFileHandle Read, SafeFileHandle Write)? stderr = null;
        try
        {
            stderr = Descriptors.OpenOutputChannel();
            stdoutReader = stdout.Read;
            stderrReader = stderr.Value.Read;
            StdoutWriter = stdout.Write;
            StderrWriter = stderr.Value.Write;
            Drained = Task.WhenAll(Read(stdoutReader, onStdoutLine), Read(stderrReader, onStderrLine));
        }
        catch
        {
            Volatile.Write(ref closed, true);
            stdout.Read.Dispose();
            stdout.Write.Dispose();
            stderr?.Read.Dispose();
            stderr?.Write.Dispose();
            throw;
        }
    }

    public SafeFileHandle StdoutWriter { get; }

    public SafeFileHandle StderrWriter { get; }

    public Task Drained { get; }

    public Task Failed => failed.Task;

    public Exception? Failure => Volatile.Read(ref failure);

    public Task Ended => Drained.ContinueWith(
        drained => drained.IsCompletedSuccessfully && !Volatile.Read(ref closed) ? Task.CompletedTask : Task.FromCanceled(new CancellationToken(canceled: true)),
        CancellationToken.None,
        TaskContinuationOptions.ExecuteSynchronously,
        TaskScheduler.Default).Unwrap();

    public void ReleaseWriters()
    {
        StdoutWriter.Dispose();
        StderrWriter.Dispose();
    }

    public void Close()
    {
        Volatile.Write(ref closed, true);
        ReleaseWriters();
        stdoutReader.Dispose();
        stderrReader.Dispose();
    }

    public async Task CloseAsync(TimeSpan bound)
    {
        Close();
        await Drained.WaitAsync(bound).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
    }

    private Task Read(SafeFileHandle reader, Action<string> onLine) => Task.Factory.StartNew(
        () =>
        {
            using (reader)
            {
                try
                {
                    var lines = new LineSplitter(line =>
                    {
                        if (!Volatile.Read(ref closed)) onLine(line);
                    });
                    var chunk = new byte[ChunkBytes];
                    while (!Volatile.Read(ref closed))
                    {
                        if (!Descriptors.WaitReadable(reader, PollMilliseconds)) continue;
                        var read = RandomAccess.Read(reader, chunk, 0);
                        if (read == 0) break;
                        lines.Add(chunk.AsSpan(0, read));
                    }

                    lines.Finish();
                }
                catch (ObjectDisposedException) when (Volatile.Read(ref closed))
                {
                }
                catch (Exception error)
                {
                    Interlocked.CompareExchange(ref failure, error, null);
                    failed.TrySetResult();
                    throw;
                }
            }
        },
        CancellationToken.None,
        TaskCreationOptions.LongRunning,
        TaskScheduler.Default);

    private sealed class LineSplitter(Action<string> onLine)
    {
        private readonly Decoder decoder = Encoding.UTF8.GetDecoder();
        private readonly StringBuilder line = new();
        private char[] chars = [];
        private bool afterCarriageReturn;

        public void Add(ReadOnlySpan<byte> bytes) => Take(bytes, flush: false);

        public void Finish()
        {
            Take([], flush: true);
            if (line.Length > 0) Emit();
        }

        private void Take(ReadOnlySpan<byte> bytes, bool flush)
        {
            var count = decoder.GetCharCount(bytes, flush);
            if (chars.Length < count) chars = new char[count];
            decoder.GetChars(bytes, chars, flush);
            foreach (var character in chars.AsSpan(0, count))
            {
                if (character == '\n' && afterCarriageReturn)
                {
                    afterCarriageReturn = false;
                    continue;
                }

                afterCarriageReturn = character == '\r';
                if (character is '\r' or '\n')
                {
                    Emit();
                }
                else
                {
                    line.Append(character);
                }
            }
        }

        private void Emit()
        {
            onLine(line.ToString());
            line.Clear();
        }
    }
}
