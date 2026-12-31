namespace PocketAgent;

// Usage checks run independently of conversation progress heartbeats and align to the desktop's local clock.
public sealed class UsageHeartbeatService(ProviderUsage usage, HostSettings settings, IHostApplicationLifetime application) : BackgroundService
{
    public static DateTimeOffset NextCheckAt(DateTimeOffset now, int intervalSeconds)
    {
        if (intervalSeconds is < 15 or > 86400)
            throw new ArgumentOutOfRangeException(nameof(intervalSeconds));
        // Align each day to local midnight, including for intervals that do not divide an hour or day.
        var interval = TimeSpan.FromSeconds(intervalSeconds);
        var elapsed = now.TimeOfDay;
        var untilBoundary = interval.Ticks - elapsed.Ticks % interval.Ticks;
        var untilMidnight = TimeSpan.TicksPerDay - elapsed.Ticks;
        return now.AddTicks(Math.Min(untilBoundary, untilMidnight));
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!settings.EnableHeartbeats || settings.UsageWindowCheckIntervalSeconds == 0) return;
        var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var registration = application.ApplicationStarted.Register(() => ready.TrySetResult());
        await ready.Task.WaitAsync(stoppingToken);
        while (!stoppingToken.IsCancellationRequested)
        {
            var now = DateTimeOffset.Now;
            var next = NextCheckAt(now, settings.UsageWindowCheckIntervalSeconds);
            await Task.Delay(next - now, stoppingToken);
            // Resume from sleep with a single check, not a burst for missed intervals.
            await usage.TryKeepFiveHourWindowActive();
        }
    }
}
