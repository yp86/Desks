#:property TargetFramework=net10.0-windows
#:property UseWindowsForms=true
#:property UseWPF=true
#:property PublishAot=false
#:property AssemblyName=Desks.MiniBarSmoke
#:project ../desktop/Desks.csproj

using Desks;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

// dotnet run --file test/minibar-smoke.cs
internal static class MiniBarSmoke
{
    [STAThread]
    static void Main()
    {
        // The control reads its settings at construction. Use the default sound settings in an isolated profile.
        Environment.SetEnvironmentVariable("LOCALAPPDATA", Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString()));
        using var bar = new MiniBar(SystemIcons.Application, _ => {});
        var list = bar.Controls.OfType<ListBox>().Single();
        var other = new MiniBarItem(Guid.NewGuid(), "Current notebook", "wait", "Waiting", "Game", "Claude");
        var chat = new MiniBarItem(Guid.NewGuid(), "Chat design", "wait", "Waiting", "Game", "Codex");

        void Check(MiniBarItem[] rows, MiniBarItem[] hidden, DeskSound sound, params (Guid Desk, bool Unread)[] expected)
        {
            var actual = bar.ApplySnapshot(rows, hidden, other.Desk);
            if (actual != sound) throw new Exception($"Expected {sound}, got {actual}.");
            var items = list.Items.Cast<MiniBarItem>().Select(item => (item.Desk, item.Unread));
            if (!items.SequenceEqual(expected)) throw new Exception("Unexpected visible notebooks, order or unread flags.");
        }

        Check([chat, other], [], DeskSound.None, (chat.Desk, false), (other.Desk, false));
        var intake = new MiniBarItem(Guid.NewGuid(), "New request", "wait", "Waiting", "Game", "")
            with { Attention = ["intake/new-request"] };
        Check([intake, chat, other], [], DeskSound.Intake, (intake.Desk, true), (chat.Desk, false), (other.Desk, false));
        Check([intake, chat, other], [], DeskSound.None, (intake.Desk, true), (chat.Desk, false), (other.Desk, false));
        chat = chat with { ResultCount = 1, ResultId = "design" };
        Check([chat, other], [], DeskSound.Page, (chat.Desk, true), (other.Desk, false));
        // A question and the move can arrive in the same refresh.
        var deferred = chat with { Kind = "deferred", Attention = ["knock/first-question"] };
        Check([other], [deferred], DeskSound.None, (other.Desk, false));
        Check([], [deferred], DeskSound.None);
        chat = deferred with { Kind = "attention" };
        Check([chat, other], [], DeskSound.None, (chat.Desk, false), (other.Desk, false));
        chat = chat with { ResultCount = 2, ResultId = "revised design", Attention = [] };
        Check([chat, other], [], DeskSound.Page, (chat.Desk, true), (other.Desk, false));
        Console.WriteLine("MiniBar drawer, restore and new result passed.");
    }
}
