using System.Text;

namespace Desks;

internal readonly record struct Change(int Start, int End, int Next, int Inserted);

internal static class LineDiff
{
    private readonly record struct Op(char Kind, string Text);

    // Keep line terminators. Editing the final newline is a real change.
    internal static string[] Lines(string text)
    {
        var lines = new List<string>();
        int left = 0, end;
        while ((end = text.IndexOf('\n', left)) >= 0)
        {
            lines.Add(text[left..(end + 1)]);
            left = end + 1;
        }
        if (left < text.Length) lines.Add(text[left..]);
        return [.. lines];
    }

    // Myers' search uses the same tie break for repeated lines as the UI.
    // A 1,000 edit limit bounds the saved frontiers to about four MiB.
    private static List<Op> Middle(string[] a, string[] b)
    {
        var trace = new List<int[]>();
        int max = Math.Min(1000, a.Length + b.Length), offset = max + 1;
        var furthest = new int[2 * max + 3];
        for (int d = 0; d <= max; d++)
        {
            trace.Add(furthest[(offset - d - 1)..(offset + d + 2)]);
            for (int k = -d; k <= d; k += 2)
            {
                int x = k == -d || (k != d && furthest[offset + k - 1] < furthest[offset + k + 1])
                    ? furthest[offset + k + 1] : furthest[offset + k - 1] + 1;
                int y = x - k;
                while (x < a.Length && y < b.Length && a[x] == b[y]) { x++; y++; }
                furthest[offset + k] = x;
                if (x >= a.Length && y >= b.Length) return Backtrack(a, b, trace);
            }
        }
        return [.. a.Select(line => new Op('-', line)), .. b.Select(line => new Op('+', line))];
    }

    private static List<Op> Backtrack(string[] a, string[] b, List<int[]> trace)
    {
        var ops = new List<Op>();
        int x = a.Length, y = b.Length;
        for (int d = trace.Count - 1; d >= 0; d--)
        {
            int At(int i) => trace[d][i + d + 1];
            int k = x - y;
            int prev = k == -d || (k != d && At(k - 1) < At(k + 1)) ? k + 1 : k - 1;
            int left = At(prev), right = left - prev;
            while (x > left && y > right) { ops.Add(new(' ', a[--x])); y--; }
            if (d > 0) ops.Add(x == left ? new('+', b[right]) : new('-', a[left]));
            x = left;
            y = right;
        }
        ops.Reverse();
        return ops;
    }

    private static (int FirstLine, List<Op> Ops)? Compare(string before, string after, int context, int limit)
    {
        var a = Lines(before);
        var b = Lines(after);
        int start = 0, endA = a.Length, endB = b.Length;
        while (start < endA && start < endB && a[start] == b[start]) start++;
        while (endA > start && endB > start && a[endA - 1] == b[endB - 1]) { endA--; endB--; }
        if (endA - start + endB - start > limit) return null;
        int first = Math.Max(0, start - context);
        var result = new List<Op>();
        for (int i = first; i < start; i++) result.Add(new(' ', a[i]));
        result.AddRange(Middle(a[start..endA], b[start..endB]));
        for (int i = endA; i < Math.Min(a.Length, endA + context); i++) result.Add(new(' ', a[i]));
        return (first, result);
    }

    public static string? Unified(string before, string after, int context = 3, int limit = int.MaxValue)
    {
        if (Compare(before, after, context, limit) is not { } comparison) return null;
        var (firstLine, ops) = comparison;
        var edits = Enumerable.Range(0, ops.Count).Where(i => ops[i].Kind != ' ').ToArray();
        var result = new StringBuilder();
        int left = firstLine + 1, right = left, cursor = 0;
        void Advance(int to)
        {
            for (; cursor < to; cursor++)
            {
                if (ops[cursor].Kind != '+') left++;
                if (ops[cursor].Kind != '-') right++;
            }
        }
        for (int i = 0; i < edits.Length; i++)
        {
            int first = edits[i];
            while (i + 1 < edits.Length && edits[i + 1] - edits[i] <= 2 * context) i++;
            int begin = Math.Max(0, first - context), end = Math.Min(ops.Count, edits[i] + context + 1);
            Advance(begin);
            int oldLine = left, newLine = right;
            Advance(end);
            int removed = left - oldLine, added = right - newLine;
            result.Append($"@@ -{(removed > 0 ? oldLine : oldLine - 1)},{removed} +{(added > 0 ? newLine : newLine - 1)},{added} @@\n");
            for (int j = begin; j < end; j++)
            {
                result.Append(ops[j].Kind).Append(ops[j].Text);
                if (!ops[j].Text.EndsWith('\n')) result.Append("\n\\ No newline at end of file\n");
            }
        }
        return result.ToString();
    }

    public static List<Change> Ranges(string before, string after)
    {
        var (left, ops) = Compare(before, after, 0, int.MaxValue)!.Value;
        int right = left;
        var edits = new List<Change>();
        for (int i = 0; i < ops.Count;)
        {
            if (ops[i].Kind == ' ') { i++; left++; right++; continue; }
            int start = left, next = right;
            while (i < ops.Count && ops[i].Kind != ' ')
                if (ops[i++].Kind == '-') left++; else right++;
            edits.Add(new(start, left, next, right - next));
        }
        return edits;
    }
}
