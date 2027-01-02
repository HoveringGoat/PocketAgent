using System.Text.Json;

namespace PocketAgent;

public sealed record UsageWindow(int RemainingPercent, DateTimeOffset? ResetsAt, long WindowMinutes);
public sealed record UsageStatus(bool Available, UsageWindow? FiveHour, UsageWindow? Weekly, bool Exhausted, DateTimeOffset? NextResetAt, DateTimeOffset CheckedAt, string? UnavailableReason = null);

public sealed class ProviderUsage(CodexConnection codex, HostSettings settings, LocalStore store, TimeProvider? timeProvider = null)
{
    private readonly TimeProvider clock = timeProvider ?? TimeProvider.System;
    private readonly SemaphoreSlim gate = new(1, 1);
    private UsageStatus? current;
    private bool authenticationModeUnsupported;
    public async Task<UsageStatus> Check(bool force = false, bool refreshCached = false)
    {
        await gate.WaitAsync();
        try
        {
            if (force) authenticationModeUnsupported = false;
            var cached = Volatile.Read(ref current);
            if (!force && authenticationModeUnsupported && cached is not null) return cached;
            if (!force && !refreshCached && cached is not null && DateTimeOffset.UtcNow - cached.CheckedAt < TimeSpan.FromSeconds(20)) return cached;
            try
            {
                await codex.EnsureStarted();
                Update(await codex.Request("account/rateLimits/read", new { }));
            }
            catch (ApiException exception)
            {
                var unsupported = exception.Message.Contains("chatgpt authentication required", StringComparison.OrdinalIgnoreCase);
                authenticationModeUnsupported = unsupported;
                Volatile.Write(ref current, new(false, null, null, false, null, DateTimeOffset.UtcNow,
                    unsupported ? "Usage limits are unavailable for Platform API-key authentication." : "Usage limits are unavailable."));
            }
            return Volatile.Read(ref current)!;
        }
        finally { gate.Release(); }
    }
    public void Update(JsonElement data)
    {
        // Account IDs, credits, plan information and upsell payloads are never exposed.
        var bucket = data.Field("rateLimitsByLimitId").Field("codex");
        if (bucket.ValueKind != JsonValueKind.Object) bucket = data.Field("rateLimits");
        var windows = new[] { Window(bucket.Field("primary")), Window(bucket.Field("secondary")) }.OfType<UsageWindow>().ToArray();
        var exhausted = windows.Where(window => window.RemainingPercent == 0).ToArray();
        var resets = exhausted.Select(window => window.ResetsAt).OfType<DateTimeOffset>().Where(time => time > DateTimeOffset.UtcNow).ToArray();
        authenticationModeUnsupported = false;
        Volatile.Write(ref current, new(windows.Length > 0, windows.FirstOrDefault(window => window.WindowMinutes == 300),
            windows.FirstOrDefault(window => window.WindowMinutes == 10080), exhausted.Length > 0,
            resets.Length > 0 ? resets.Max() : null, DateTimeOffset.UtcNow));
    }

    public async Task TryKeepFiveHourWindowActive()
    {
        if (!settings.EnableHeartbeats || settings.UsageWindowCheckIntervalSeconds == 0 ||
            UsageHeartbeatService.IsBlackout(settings, clock.GetUtcNow())) return;
        var windowKey = "unknown";
        try
        {
            var status = await Check(refreshCached: true);
            var window = status.FiveHour;
            if (!status.Available || status.Exhausted || window is null || window.RemainingPercent != 100 ||
                UsageHeartbeatService.IsBlackout(settings, clock.GetUtcNow())) return;

            windowKey = window.ResetsAt?.ToUnixTimeSeconds().ToString(System.Globalization.CultureInfo.InvariantCulture) ?? "unknown";
            // Claim before dispatch. A lost acknowledgement or host restart must not replay an uncertain turn.
            var claimedAt = clock.GetUtcNow();
            if (!store.TryClaimUsageHeartbeat(windowKey, claimedAt)) return;

            await codex.EnsureStarted();
            var thread = await codex.Request("thread/start", CodexPermissions.Apply(settings, new
            {
                cwd = settings.RepositoryPath,
                model = "gpt-5.6-luna",
                ephemeral = true
            }));
            var threadId = thread.Field("thread").Text("id");
            if (threadId.Length == 0) throw new ApiException(502, "Codex returned no heartbeat thread ID.");
            if (UsageHeartbeatService.IsBlackout(settings, clock.GetUtcNow()))
            {
                // No turn was submitted. Allow this same window to be claimed at blackout end.
                store.ReleaseUndispatchedUsageHeartbeat(windowKey, claimedAt);
                return;
            }
            await codex.Request("turn/start", CodexPermissions.Apply(settings, new
            {
                threadId,
                cwd = settings.RepositoryPath,
                input = new[] { new { type = "text", text = "ping", text_elements = Array.Empty<object>() } },
                model = "gpt-5.6-luna",
                effort = "low"
            }, turn: true, workingDirectory: settings.RepositoryPath));
            ServerDiagnostics.Log("heartbeat", Microsoft.Extensions.Logging.LogLevel.Information,
                $"usage_window_started model=gpt-5.6-luna effort=low window_reset={windowKey}");
        }
        catch (Exception exception)
        {
            ServerDiagnostics.Log("heartbeat", Microsoft.Extensions.Logging.LogLevel.Warning,
                $"usage_window_start_failed model=gpt-5.6-luna effort=low window_reset={windowKey}", exception);
        }
    }
    private static UsageWindow? Window(JsonElement value)
    {
        if (!value.Field("usedPercent").TryGetInt32Safe(out var percent)) return null;
        DateTimeOffset? reset = value.Field("resetsAt").TryGetInt64Safe(out var seconds) && seconds > 0 && seconds < 253402300799 ? DateTimeOffset.FromUnixTimeSeconds(seconds) : null;
        return new(Math.Clamp(100 - percent, 0, 100), reset, value.Field("windowDurationMins").TryGetInt64Safe(out var minutes) ? minutes : 0);
    }
}
