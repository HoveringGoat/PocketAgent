using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using PocketAgent;

internal static class ExternalConversationChecks
{
    public static void Run(string root) => Task.Run(() => RunAsync(root)).GetAwaiter().GetResult();

    private static async Task RunAsync(string root)
    {
        var directory = Path.Combine(root, ".local", "external-conversation-check-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        var threadId = "external-refresh-thread";
        var statePath = Path.Combine(directory, "fixture-history.json");
        await File.WriteAllTextAsync(statePath, JsonSerializer.Serialize(new Dictionary<string, object>
        {
            [threadId] = new
            {
                id = threadId,
                name = "External refresh fixture",
                source = new { subAgent = new { other = "guardian" } },
                cwd = root,
                model = "gpt-6.1-sol",
                historyMode = "legacy",
                updatedAt = DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
                status = new { type = "idle" },
                turns = new[]
                {
                    new
                    {
                        id = "first-turn",
                        status = "completed",
                        startedAt = 1700000000,
                        completedAt = 1700000010,
                        durationMs = 10000,
                        items = new object[]
                        {
                            new { id = "first-user", type = "userMessage", content = new[] { new { type = "text", text = "First prompt" } } },
                            new { id = "first-reply", type = "agentMessage", text = "First reply" }
                        }
                    }
                }
            }
        }));
        var previousFixtureState = Environment.GetEnvironmentVariable("POCKETAGENT_FIXTURE_STATE");
        Environment.SetEnvironmentVariable("POCKETAGENT_FIXTURE_STATE", statePath);
        var previousUnused = Environment.GetEnvironmentVariable("POCKETAGENT_FIXTURE_USAGE_UNUSED");
        Environment.SetEnvironmentVariable("POCKETAGENT_FIXTURE_USAGE_UNUSED", "1");
        var node = FindNode();
        var host = new HostSettings
        {
            ListenAddress = "127.0.0.1",
            Port = FreePort(),
            RepositoryPath = root,
            DataDirectory = directory,
            CodexExecutable = node,
            CodexArguments = [Path.Combine(root, "tests", "fixtures", "codex.mjs")]
        };
        var app = RelayHost.Create([], host);
        try
        {
            await app.StartAsync().ConfigureAwait(false);
            var service = app.Services.GetRequiredService<Conversations>();
            var connection = app.Services.GetRequiredService<CodexConnection>();
            await app.Services.GetRequiredService<ProviderUsage>().TryKeepFiveHourWindowActive().ConfigureAwait(false);
            var providerThreads = (await connection.Request("thread/list", new { sourceKinds = new[] { "vscode" } }).ConfigureAwait(false))
                .GetProperty("data").EnumerateArray().ToArray();
            var hidden = providerThreads.Single(row => row.GetProperty("model").GetString() == "gpt-5.6-luna");
            if (!hidden.GetProperty("ephemeral").GetBoolean())
                throw new InvalidOperationException("A usage heartbeat must be ephemeral.");
            var external = await service.ListExternal().ConfigureAwait(false);
            if (external.Any(row => row.Id == hidden.GetProperty("id").GetString()) || (await service.List().ConfigureAwait(false)).Length != 0)
                throw new InvalidOperationException("A usage heartbeat leaked into client-visible conversations.");
            var summary = external.Single(row => row.Id == threadId);
            var first = await service.GetExternal(summary).ConfigureAwait(false);
            if (!first.Items.Any(item => item.Text == "First reply"))
                throw new InvalidOperationException("The external fixture did not load its first turn.");

            await connection.Request("fixture/append-turn", new { threadId, turnId = "second-turn", text = "Second prompt" }).ConfigureAwait(false);
            var refreshed = await service.GetExternal(summary).ConfigureAwait(false);
            if (!refreshed.Items.Any(item => item.Text == "Second prompt reply"))
                throw new InvalidOperationException("Refreshing an external conversation did not load a later Codex turn.");

            await connection.Request("fixture/set-status", new { threadId, status = new { type = "active", activeTurnId = "active-turn" } }).ConfigureAwait(false);
            await AssertActiveAdoptionRejected(service, summary).ConfigureAwait(false);
            var active = await service.GetExternal(summary).ConfigureAwait(false);
            if (active.Status != "running" || active.ActiveTurnId != "active-turn")
                throw new InvalidOperationException("A rejected adoption did not preserve the provider's active state.");

            await connection.Request("fixture/request-approval", new { threadId, turnId = "active-turn" }).ConfigureAwait(false);
            var pending = await WaitForPendingRequest(service, summary).ConfigureAwait(false);
            if (pending.Requests.Length != 1 || pending.Requests[0].Method != "item/commandExecution/requestApproval")
                throw new InvalidOperationException("An external pending request was not observable.");
            await AssertReadOnly(() => service.Answer(threadId, pending.Requests[0].Id, new AnswerRequest("accept", null)), "answering").ConfigureAwait(false);
            await AssertReadOnly(() => service.Interrupt(threadId), "interrupting").ConfigureAwait(false);
            await connection.Request("fixture/resolve-approval", new { threadId }).ConfigureAwait(false);

            await connection.Request("fixture/set-status", new { threadId, status = new { type = "idle" } }).ConfigureAwait(false);
            var adopted = await service.AdoptExternal(summary).ConfigureAwait(false);
            if (adopted.External || adopted.Status != "idle" || !(await service.List().ConfigureAwait(false)).Any(row => row.Id == threadId))
                throw new InvalidOperationException("An idle external conversation was not imported as a regular conversation.");
            Console.WriteLine("PASS external transcript refresh and active-adoption guard.");
        }
        finally
        {
            await app.StopAsync().ConfigureAwait(false);
            await app.DisposeAsync().ConfigureAwait(false);
            Environment.SetEnvironmentVariable("POCKETAGENT_FIXTURE_STATE", previousFixtureState);
            Environment.SetEnvironmentVariable("POCKETAGENT_FIXTURE_USAGE_UNUSED", previousUnused);
        }
    }

    private static async Task AssertActiveAdoptionRejected(Conversations service, ConversationSummary summary)
    {
        try
        {
            await service.AdoptExternal(summary).ConfigureAwait(false);
        }
        catch (ApiException exception) when (exception.Status == 409)
        {
            return;
        }
        throw new InvalidOperationException("Adopting an active external conversation must be rejected.");
    }

    private static async Task<ConversationSnapshot> WaitForPendingRequest(Conversations service, ConversationSummary summary)
    {
        for (var attempt = 0; attempt < 100; attempt++)
        {
            var snapshot = await service.GetExternal(summary).ConfigureAwait(false);
            if (snapshot.Requests.Length > 0) return snapshot;
            await Task.Delay(20).ConfigureAwait(false);
        }
        throw new InvalidOperationException("Timed out waiting for the external pending request.");
    }

    private static async Task AssertReadOnly(Func<Task> action, string operation)
    {
        try
        {
            await action().ConfigureAwait(false);
        }
        catch (ApiException exception) when (exception.Status == 409)
        {
            return;
        }
        throw new InvalidOperationException($"External conversations must reject {operation} while they are read-only.");
    }

    private static string FindNode()
    {
        foreach (var directory in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            var candidate = Path.Combine(directory, OperatingSystem.IsWindows() ? "node.exe" : "node");
            if (File.Exists(candidate)) return candidate;
        }
        throw new InvalidOperationException("Node.js is required for the external conversation fixture check.");
    }

    private static int FreePort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }
}
