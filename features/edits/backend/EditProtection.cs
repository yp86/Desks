namespace Desks;

internal static class EditProtection
{
    public static int Boundary(int position, List<Change> edits, bool right)
    {
        int delta = 0;
        foreach (var e in edits)
        {
            if (position < e.Start) break;
            if (position == e.Start && position == e.End) return right ? e.Next : e.Next + e.Inserted;
            if (position == e.Start) return e.Next;
            if (position < e.End) return right ? e.Next + e.Inserted : e.Next;
            delta = e.Next + e.Inserted - e.End;
        }
        return position + delta;
    }

    public static bool Preserves(string original, string external, string current, string proposal)
    {
        var intervening = LineDiff.Ranges(external, current);
        var edited = LineDiff.Ranges(current, proposal);
        foreach (var range in LineDiff.Ranges(external, original))
        {
            // Reverse diff restores a deletion. Protect both edges even if later edits moved it.
            bool shortened = range.Inserted > range.End - range.Start;
            int start = Boundary(range.Start, intervening, false), end = Boundary(range.End, intervening, true);
            if (shortened)
            {
                start = Math.Min(start, Boundary(range.Start, intervening, true));
                end = Math.Max(end, Boundary(range.End, intervening, false));
            }
            if (shortened || start >= end)
            {
                if (edited.Any(e => e.Start <= Math.Max(start, end) && Math.Min(start, end) <= e.End)) return false;
            }
            else if (edited.Any(e => e.Start < end && start < e.End)) return false;
        }
        return true;
    }
}
