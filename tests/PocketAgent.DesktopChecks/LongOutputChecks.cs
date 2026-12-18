using System.Reflection;
using PocketAgent;

internal static class LongOutputChecks
{
    public static void Run()
    {
        var bounded = typeof(Conversations).GetMethod("Bounded", BindingFlags.NonPublic | BindingFlags.Static)
            ?? throw new InvalidOperationException("Conversations.Bounded was not found.");
        var text = new string('x', 8_001);
        var detail = new string('y', 16_001);
        var item = new DisplayItem("long-output", "agentMessage", text, detail, "completed");
        var result = (DisplayItem)(bounded.Invoke(null, [item])
            ?? throw new InvalidOperationException("Conversations.Bounded returned no item."));

        if (result.Text != text)
            throw new InvalidOperationException("Long agent messages must reach clients without output truncation.");
        if (result.Detail != detail)
            throw new InvalidOperationException("Long command output must reach clients without output truncation.");

        Console.WriteLine("PASS long output remains intact in conversation payloads.");
    }
}
