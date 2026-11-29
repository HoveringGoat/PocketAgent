using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Threading;

namespace PocketAgent.Desktop;

public partial class MainWindow
{
    private readonly DispatcherTimer transcriptWheelTimer = new(DispatcherPriority.Input)
    {
        Interval = TimeSpan.FromMilliseconds(16)
    };
    private long transcriptWheelStart;
    private double transcriptWheelOrigin, transcriptWheelTarget;

    private static bool ShouldSendWithEnter(ComposerSendMode mode, ModifierKeys modifiers) => mode switch
    {
        ComposerSendMode.ShiftEnter => modifiers is ModifierKeys.Shift or ModifierKeys.Control,
        ComposerSendMode.ButtonOnly => false,
        _ => modifiers is ModifierKeys.None or ModifierKeys.Control
    };

    private void ComposerSendChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!IsLoaded || ComposerSendSetting.SelectedIndex < 0) return;
        settings.ComposerSend = (ComposerSendMode)ComposerSendSetting.SelectedIndex;
        UpdateComposerShortcutHelp();
        SaveInterfacePreferences();
    }

    private void UpdateComposerShortcutHelp()
    {
        ComposerShortcutHelp.Text = settings.ComposerSend switch
        {
            ComposerSendMode.ShiftEnter => "Shift+Enter or Ctrl+Enter sends. Enter adds a new line.",
            ComposerSendMode.ButtonOnly => "Use the Send button. Enter, Shift+Enter and Ctrl+Enter add a new line.",
            _ => "Enter or Ctrl+Enter sends. Shift+Enter adds a new line."
        };
        SendButton.ToolTip = ComposerShortcutHelp.Text;
    }

    private void ChatScrollSensitivityChanged(object sender, RoutedPropertyChangedEventArgs<double> e)
    {
        if (!IsLoaded) return;
        settings.ChatScrollSensitivity = (int)e.NewValue;
        SaveInterfacePreferences();
    }

    private async void SaveInterfacePreferences() => await Act(() =>
    {
        settings.Save();
        return Task.CompletedTask;
    });

    private void ScrollTranscriptWheel(object sender, MouseWheelEventArgs e)
    {
        e.Handled = true;
        var lines = SystemParameters.WheelScrollLines;
        if (lines == 0 || e.Delta == 0 || TranscriptScroll.ScrollableHeight == 0) return;
        var step = lines < 0 ? TranscriptScroll.ViewportHeight : lines * 16.0;
        var destination = transcriptWheelTimer.IsEnabled ? transcriptWheelTarget : TranscriptScroll.VerticalOffset;
        var sensitivity = Math.Clamp(settings.ChatScrollSensitivity, 25, 250) / 100.0;
        transcriptWheelOrigin = TranscriptScroll.VerticalOffset;
        transcriptWheelTarget = Math.Clamp(destination - e.Delta / 120.0 * step * sensitivity, 0, TranscriptScroll.ScrollableHeight);
        if (transcriptWheelTarget < TranscriptScroll.ScrollableHeight)
            followingLatest = false;

        if (!SystemParameters.ClientAreaAnimation)
        {
            TranscriptScroll.ScrollToVerticalOffset(transcriptWheelTarget);
            return;
        }

        transcriptWheelStart = Stopwatch.GetTimestamp();
        transcriptWheelTimer.Start();
    }

    private void AnimateTranscriptWheel(object? sender, EventArgs e)
    {
        var progress = Math.Min(1, Stopwatch.GetElapsedTime(transcriptWheelStart).TotalMilliseconds / 140);
        var target = Math.Min(transcriptWheelTarget, TranscriptScroll.ScrollableHeight);
        if (progress == 1)
        {
            transcriptWheelTimer.Stop();
            followingLatest = target >= TranscriptScroll.ScrollableHeight;
        }
        var eased = 1 - Math.Pow(1 - progress, 3);
        TranscriptScroll.ScrollToVerticalOffset(transcriptWheelOrigin + (target - transcriptWheelOrigin) * eased);
    }

    private void CancelTranscriptWheel(object sender, RoutedEventArgs e) => transcriptWheelTimer.Stop();
}
