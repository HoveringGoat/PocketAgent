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

    public static (bool Active, DateTimeOffset EndsAt) GetBlackout(
        DateTimeOffset now, TimeZoneInfo zone, TimeOnly start, TimeOnly end)
    {
        var date = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(now, zone).DateTime);
        var endDate = date;
        var endsAt = Boundary(endDate, end, zone, isEnd: true);
        if (now >= endsAt)
        {
            endDate = endDate.AddDays(1);
            endsAt = Boundary(endDate, end, zone, isEnd: true);
        }
        var startDate = start > end ? endDate.AddDays(-1) : endDate;
        return (now >= Boundary(startDate, start, zone, isEnd: false), endsAt);
    }

    internal static bool IsBlackout(HostSettings settings, DateTimeOffset now) =>
        settings.UsageHeartbeatBlackoutEnabled &&
        GetBlackout(now, TimeZoneInfo.Local, settings.UsageHeartbeatBlackoutStart, settings.UsageHeartbeatBlackoutEnd).Active;

    public static DateTimeOffset NextCheckAt(DateTimeOffset now, HostSettings settings, TimeZoneInfo zone)
    {
        var next = NextCheckAt(TimeZoneInfo.ConvertTime(now, zone), settings.UsageWindowCheckIntervalSeconds);
        if (!settings.UsageHeartbeatBlackoutEnabled)
            return next;
        var blackout = GetBlackout(now, zone, settings.UsageHeartbeatBlackoutStart, settings.UsageHeartbeatBlackoutEnd);
        return blackout.Active || blackout.EndsAt < next ? blackout.EndsAt : next;
    }

    private static DateTimeOffset Boundary(DateOnly date, TimeOnly time, TimeZoneInfo zone, bool isEnd)
    {
        var local = date.ToDateTime(time);
        while (zone.IsInvalidTime(local))
            local = local.AddMinutes(1);
        // Cover both occurrences of an ambiguous time in the fall.
        var offset = zone.IsAmbiguousTime(local)
            ? (isEnd ? zone.GetAmbiguousTimeOffsets(local).Min() : zone.GetAmbiguousTimeOffsets(local).Max())
            : zone.GetUtcOffset(local);
        return new(local, offset);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!settings.EnableHeartbeats || settings.UsageWindowCheckIntervalSeconds == 0) return;
        var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var registration = application.ApplicationStarted.Register(() => ready.TrySetResult());
        await ready.Task.WaitAsync(stoppingToken);
        if (settings.UsageHeartbeatBlackoutEnabled && !stoppingToken.IsCancellationRequested)
            await usage.TryKeepFiveHourWindowActive();
        while (!stoppingToken.IsCancellationRequested)
        {
            var now = DateTimeOffset.Now;
            var next = NextCheckAt(now, settings, TimeZoneInfo.Local);
            // Recheck wall time after sleep even when the next scheduled check is hours away.
            var maxWait = settings.UsageHeartbeatBlackoutEnabled ? TimeSpan.FromSeconds(15) : next - now;
            while (next - DateTimeOffset.UtcNow is { Ticks: > 0 } remaining)
                await Task.Delay(remaining < maxWait ? remaining : maxWait, stoppingToken);
            stoppingToken.ThrowIfCancellationRequested();
            await usage.TryKeepFiveHourWindowActive();
        }
    }
}
