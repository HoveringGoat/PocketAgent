using System.Text.Json;
using System.Windows;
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
        CheckBlackout();
        Console.WriteLine("PASS clock-aligned usage checks, interval validation and settings round trip.");
    }

    public static void VerifyWindow()
    {
        var settings = new DesktopSettings { StartServerOnLaunch = false, CheckUpdatesOnStartup = false,
            Host = new HostSettings
            {
                UsageWindowCheckIntervalSeconds = 3600,
                UsageHeartbeatBlackoutEnabled = true,
                UsageHeartbeatBlackoutStart = new(22, 30),
                UsageHeartbeatBlackoutEnd = new(6, 15)
            } };
        settings.Save();
        var window = new MainWindow();
        if (window.FindName("UsageWindowCheckIntervalSetting") is not TextBox box || box.Text != "3600")
            throw new InvalidOperationException("The desktop did not load the saved hourly usage-check interval.");
        var toggle = (CheckBox)window.FindName("UsageHeartbeatBlackoutSetting");
        var start = (TextBox)window.FindName("UsageHeartbeatBlackoutStartSetting");
        var end = (TextBox)window.FindName("UsageHeartbeatBlackoutEndSetting");
        if (toggle.IsChecked != true || start.Text != "22:30" || end.Text != "06:15")
            throw new InvalidOperationException("The desktop did not load the saved blackout.");
        ((TabControl)window.FindName("Navigation")).SelectedIndex = 2;
        ((TabControl)window.FindName("SettingsTabs")).SelectedItem = window.FindName("CodexSettingsTab");
        window.Show();
        foreach (var size in new[] { new Size(window.MinWidth, window.MinHeight), new Size(1150, 820) })
        {
            window.Width = size.Width;
            window.Height = size.Height;
            window.UpdateLayout();
            start.BringIntoView();
            end.BringIntoView();
            window.UpdateLayout();
            var startBounds = start.TransformToAncestor(window).TransformBounds(new Rect(start.RenderSize));
            var endBounds = end.TransformToAncestor(window).TransformBounds(new Rect(end.RenderSize));
            var bounds = new Rect(window.RenderSize);
            if (!toggle.IsVisible || !start.IsVisible || !end.IsVisible ||
                !bounds.Contains(startBounds) || !bounds.Contains(endBounds) || startBounds.IntersectsWith(endBounds))
                throw new InvalidOperationException($"Blackout settings are clipped or overlap at {size}.");
        }
        window.Close();
        Console.WriteLine("PASS desktop Codex settings loaded the saved hourly usage interval.");
    }

    private static void CheckBlackout()
    {
        var zone = TimeZoneInfo.FindSystemTimeZoneById("Pacific Standard Time");
        var start = new TimeOnly(22, 0);
        var end = new TimeOnly(6, 15);
        var offset = TimeSpan.FromHours(-8);
        var before = new DateTimeOffset(2026, 12, 31, 22, 0, 0, offset).AddTicks(-1);
        var endAt = new DateTimeOffset(2027, 1, 1, 6, 15, 0, offset);
        var settings = new HostSettings
        {
            UsageHeartbeatBlackoutEnabled = true,
            UsageHeartbeatBlackoutStart = start,
            UsageHeartbeatBlackoutEnd = end,
            UsageWindowCheckIntervalSeconds = 86400
        };
        if (UsageHeartbeatService.GetBlackout(before, zone, start, end).Active ||
            UsageHeartbeatService.GetBlackout(before.AddTicks(1), zone, start, end) != (true, endAt) ||
            !UsageHeartbeatService.GetBlackout(endAt.AddTicks(-1), zone, new(2, 0), end).Active ||
            UsageHeartbeatService.GetBlackout(endAt, zone, start, end).Active ||
            UsageHeartbeatService.NextCheckAt(endAt.AddHours(-3), settings, zone) != endAt ||
            UsageHeartbeatService.NextCheckAt(endAt.AddDays(-1).AddHours(1), settings, zone) != endAt.AddHours(-6.25))
            throw new InvalidOperationException("Blackout boundaries or off-cadence wake-up are wrong.");
        var spring = new DateTimeOffset(2027, 3, 14, 1, 59, 0, offset);
        var springEnd = new DateTimeOffset(2027, 3, 14, 3, 0, 0, offset.Add(TimeSpan.FromHours(1)));
        if (UsageHeartbeatService.GetBlackout(spring, zone, start, new(2, 30)) != (true, springEnd))
            throw new InvalidOperationException("A skipped end must advance to the next valid local minute.");
        var fall = new DateTimeOffset(2027, 11, 7, 1, 45, 0, TimeSpan.FromHours(-7));
        var fallEnd = new DateTimeOffset(2027, 11, 7, 1, 30, 0, offset);
        if (UsageHeartbeatService.GetBlackout(fall, zone, start, new(1, 30)) != (true, fallEnd))
            throw new InvalidOperationException("A repeated end must use the later occurrence.");
    }

    private static void CheckNext(DateTimeOffset now, int seconds, DateTimeOffset expected)
    {
        var actual = UsageHeartbeatService.NextCheckAt(now, seconds);
        if (!actual.EqualsExact(expected))
            throw new InvalidOperationException($"Expected {expected:O} for {seconds}s, got {actual:O}.");
    }
}
