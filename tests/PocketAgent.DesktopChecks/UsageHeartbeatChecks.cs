using System.Text.Json;
using System.Windows.Controls;
using PocketAgent;
using PocketAgent.Desktop;

internal static class UsageHeartbeatChecks
{
    public static void Run()
    {
        var offset = TimeSpan.FromMinutes(330);
        var time = new DateTimeOffset(2026, 12, 31, 13, 42, 8, offset);
        CheckNext(time, 3600, new(2026, 12, 31, 14, 0, 0, offset));
        CheckNext(time, 300, new(2026, 12, 31, 13, 45, 0, offset));
        CheckNext(time, 30, new(2026, 12, 31, 13, 42, 30, offset));
        CheckNext(new(2026, 12, 31, 14, 0, 0, offset), 3600, new(2026, 12, 31, 15, 0, 0, offset));
        CheckNext(new(2026, 12, 31, 23, 59, 0, offset), 420, new(2027, 1, 1, 0, 0, 0, offset));
        if (JsonSerializer.Deserialize<HostSettings>("{}")!.UsageWindowCheckIntervalSeconds != 30)
            throw new InvalidOperationException("Older host settings must default to 30 seconds.");
        foreach (var value in new[] { -1, 14, 86401 })
        {
            try
            {
                new HostSettings { UsageWindowCheckIntervalSeconds = value }.Validate(requireRepository: false);
                throw new InvalidOperationException("Invalid usage-check interval was accepted.");
            }
            catch (InvalidOperationException exception) when (exception.Message.StartsWith("Usage window check interval", StringComparison.Ordinal)) { }
        }
        var settings = new DesktopSettings { StartServerOnLaunch = false, CheckUpdatesOnStartup = false,
            Host = new HostSettings { UsageWindowCheckIntervalSeconds = 3600 } };
        var restored = JsonSerializer.Deserialize<DesktopSettings>(JsonSerializer.Serialize(settings))!;
        if (restored.Host.UsageWindowCheckIntervalSeconds != 3600)
            throw new InvalidOperationException("Usage-check interval did not round-trip through desktop settings.");
        Console.WriteLine("PASS clock-aligned usage checks, interval validation and settings round trip.");
    }

    public static void VerifyWindow()
    {
        var settings = new DesktopSettings { StartServerOnLaunch = false, CheckUpdatesOnStartup = false,
            Host = new HostSettings { UsageWindowCheckIntervalSeconds = 3600 } };
        settings.Save();
        var window = new MainWindow();
        if (window.FindName("UsageWindowCheckIntervalSetting") is not TextBox box || box.Text != "3600")
            throw new InvalidOperationException("The desktop did not load the saved hourly usage-check interval.");
        Console.WriteLine("PASS desktop Codex settings loaded the saved hourly usage interval.");
    }

    private static void CheckNext(DateTimeOffset now, int seconds, DateTimeOffset expected)
    {
        var actual = UsageHeartbeatService.NextCheckAt(now, seconds);
        if (!actual.EqualsExact(expected))
            throw new InvalidOperationException($"Expected {expected:O} for {seconds}s, got {actual:O}.");
    }
}
