using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using PocketAgent;
using PocketAgent.Desktop;

internal static class UsageHeartbeatChecks
{
    public static async Task VerifyDispatchAcrossBlackout(string root)
    {
        var directory = Path.Combine(root, ".local", "usage-blackout-" + Guid.NewGuid().ToString("N"));
        var settings = new HostSettings
        {
            DataDirectory = directory,
            RepositoryPath = root,
            CodexExecutable = ExternalConversationChecks.FindNode(),
            CodexArguments = [Path.Combine(root, "tests", "fixtures", "codex.mjs")],
            UsageHeartbeatBlackoutEnabled = true,
            UsageWindowCheckIntervalSeconds = 86400
        };
        settings.Validate();
        var before = new DateTime(2027, 1, 15, 1, 59, 0);
        var clock = new BlackoutClock(new DateTimeOffset(before, TimeZoneInfo.Local.GetUtcOffset(before)));
        var fixture = new Dictionary<string, string>
        {
            ["POCKETAGENT_FIXTURE_USAGE_UNUSED"] = "1",
            ["POCKETAGENT_FIXTURE_USAGE_RESET_AT"] = clock.GetUtcNow().AddHours(9).ToUnixTimeSeconds().ToString()
        };
        var previous = fixture.Keys.ToDictionary(key => key, Environment.GetEnvironmentVariable);
        try
        {
            foreach (var (key, value) in fixture) Environment.SetEnvironmentVariable(key, value);
            await using var codex = new CodexConnection(settings);
            var usage = new ProviderUsage(codex, settings, new LocalStore(settings), clock);
            await codex.EnsureStarted();
            await codex.Request("fixture/hold-usage-thread", new { });
            var pending = usage.TryKeepFiveHourWindowActive();
            await WaitForPreparedThread(codex);
            clock.Now = clock.Now.AddMinutes(1);
            await codex.Request("fixture/release-usage-thread", new { });
            await pending.WaitAsync(TimeSpan.FromSeconds(5));
            await usage.TryKeepFiveHourWindowActive();
            if ((await UsageThreads(codex)).Single().GetProperty("turns").GetArrayLength() != 0)
                throw new InvalidOperationException("A ping was sent inside the blackout.");

            var end = UsageHeartbeatService.NextCheckAt(clock.Now, settings, TimeZoneInfo.Local);
            if (TimeZoneInfo.ConvertTime(end, TimeZoneInfo.Local).TimeOfDay != TimeSpan.FromHours(6))
                throw new InvalidOperationException("The blackout end must override the once-daily poll.");
            clock.Now = end;
            await usage.TryKeepFiveHourWindowActive();
            clock.Now = end.AddMinutes(6);
            await usage.TryKeepFiveHourWindowActive();
            var turns = (await UsageThreads(codex))
                .SelectMany(thread => thread.GetProperty("turns").EnumerateArray()).ToArray();
            if (turns.Length != 1 ||
                turns[0].GetProperty("items")[0].GetProperty("content")[0].GetProperty("text").GetString() != "ping")
                throw new InvalidOperationException("Expected exactly one ping after blackout for the same reset key.");
            Console.WriteLine("PASS blackout transition sends exactly one ping after the end for the same window.");
        }
        finally
        {
            foreach (var (key, value) in previous) Environment.SetEnvironmentVariable(key, value);
        }
    }

    private static async Task WaitForPreparedThread(CodexConnection codex)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        while ((await UsageThreads(codex)).Length == 0)
            await Task.Delay(10, timeout.Token);
    }

    private static async Task<JsonElement[]> UsageThreads(CodexConnection codex) =>
        (await codex.Request("thread/list", new { sourceKinds = new[] { "vscode" } }))
            .GetProperty("data").EnumerateArray()
            .Where(thread => thread.Text("model") == "gpt-5.6-luna").ToArray();

    private sealed class BlackoutClock(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = now;
        public override DateTimeOffset GetUtcNow() => Now.ToUniversalTime();
    }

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
