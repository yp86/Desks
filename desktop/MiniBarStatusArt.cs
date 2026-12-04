using System.Drawing.Drawing2D;

namespace Desks;

internal static class MiniBarStatusArt
{
    // The work-mode illustrations use warm paper, dark brown outlines, and green and clay accents.
    static readonly Color Ink = Color.FromArgb(59, 34, 21), Paper = Color.FromArgb(253, 240, 215),
        Wood = Color.FromArgb(218, 181, 130), Leaf = Color.FromArgb(75, 125, 94), Clay = Color.FromArgb(223, 133, 81),
        Green = Color.FromArgb(43, 96, 69), Sienna = Color.FromArgb(147, 66, 32);

    internal readonly record struct Tone(Color Text, Color Soft, Color Line);

    // Same hues as the web status pills, so a status keeps one color in both windows.
    // Status colors stay clear of the Codex green and Claude orange used for the AI name.
    internal static Tone ToneOf(string kind, string icon)
    {
        if (icon is "failed" or "exit-check")
            return new(Color.FromArgb(163, 36, 28), Color.FromArgb(251, 230, 227), Color.FromArgb(237, 195, 190));
        // A stopped run is quiet in the web pills as well.
        if (icon == "cancelled") kind = "stopped";
        return kind switch
        {
            "attention" => new(Color.FromArgb(138, 83, 0), Color.FromArgb(255, 240, 212), Color.FromArgb(226, 178, 92)),
            "run" => new(Color.FromArgb(43, 76, 126), Color.FromArgb(230, 236, 245), Color.FromArgb(201, 214, 234)),
            _ => new(Color.FromArgb(99, 96, 88), Color.FromArgb(239, 236, 230), Color.FromArgb(218, 214, 206))
        };
    }

    // A tinted tile behind the picture lets the status group read at a glance.
    internal static void DrawTile(Graphics g, string icon, string kind, Rectangle bounds)
    {
        var tone = ToneOf(kind, icon);
        var state = g.Save();
        try
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using var path = new GraphicsPath();
            float radius = bounds.Width * 0.28f;
            path.AddRoundedRectangle(new RectangleF(bounds.X + 0.5f, bounds.Y + 0.5f, bounds.Width - 1, bounds.Height - 1), new SizeF(radius, radius));
            using var fill = new SolidBrush(tone.Soft);
            using var edge = new Pen(tone.Line);
            g.FillPath(fill, path);
            g.DrawPath(edge, path);
        }
        finally { g.Restore(state); }
        Draw(g, icon, Rectangle.Inflate(bounds, -bounds.Width / 8, -bounds.Height / 8));
    }

    internal static void Draw(Graphics g, string icon, Rectangle bounds)
    {
        var state = g.Save();
        try
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TranslateTransform(bounds.X, bounds.Y);
            g.ScaleTransform(bounds.Width / 24f, bounds.Height / 24f);
            using var outline = new Pen(Ink, 1.3f) { LineJoin = LineJoin.Round, StartCap = LineCap.Round, EndCap = LineCap.Round };
            void Poly(Color fill, params PointF[] points)
            {
                using var brush = new SolidBrush(fill);
                g.FillPolygon(brush, points);
                g.DrawPolygon(outline, points);
            }
            void Box(Color fill, float x, float y, float w, float h, float radius = 1.5f)
            {
                using var path = new GraphicsPath();
                path.AddRoundedRectangle(new RectangleF(x, y, w, h), new SizeF(radius, radius));
                using var brush = new SolidBrush(fill);
                g.FillPath(brush, path);
                g.DrawPath(outline, path);
            }
            void Circle(Color fill, float x, float y, float diameter)
            {
                using var brush = new SolidBrush(fill);
                g.FillEllipse(brush, x, y, diameter, diameter);
                g.DrawEllipse(outline, x, y, diameter, diameter);
            }
            void Line(params PointF[] points) => g.DrawLines(outline, points);
            void Mark(Color color, params PointF[] points)
            {
                using var pen = new Pen(color, 1.6f) { LineJoin = LineJoin.Round, StartCap = LineCap.Round, EndCap = LineCap.Round };
                g.DrawLines(pen, points);
            }
            void Arc(float x, float y, float w, float h, float start, float sweep) => g.DrawArc(outline, x, y, w, h, start, sweep);
            void Dot(Color color, float x, float y)
            {
                using var brush = new SolidBrush(color);
                g.FillEllipse(brush, x - 0.9f, y - 0.9f, 1.8f, 1.8f);
            }

            switch (icon)
            {
                case "first-instruction": // Closed notebook, ready for its first instruction.
                    Box(Paper, 4.5f, 3, 15, 18, 2);
                    Line(new(8.5f, 3), new(8.5f, 21));
                    Mark(Green, new(11.5f, 12), new(16.5f, 12));
                    Mark(Green, new(14, 9.5f), new(14, 14.5f));
                    break;
                case "next-instruction": // Inbox with a reply slot.
                    Poly(Paper, new(5, 9), new(19, 9), new(21.5f, 14), new(21.5f, 20), new(2.5f, 20), new(2.5f, 14));
                    Poly(Leaf, new(2.5f, 14), new(8, 14), new(9.5f, 16.5f), new(14.5f, 16.5f), new(16, 14), new(21.5f, 14), new(21.5f, 20), new(2.5f, 20));
                    Mark(Green, new(12, 3), new(12, 11));
                    Mark(Green, new(9.5f, 8.5f), new(12, 11), new(14.5f, 8.5f));
                    break;
                case "queued": // Ticket to run.
                    Poly(Paper, new(3, 6), new(21, 6), new(21, 9), new(18.5f, 12), new(21, 15), new(21, 18),
                        new(3, 18), new(3, 15), new(5.5f, 12), new(3, 9));
                    Poly(Leaf, new(9.5f, 8.5f), new(15.5f, 12), new(9.5f, 15.5f));
                    break;
                case "edit-queued": // Writing tool laid over the edit queue.
                    Box(Paper, 3, 10, 12, 4);
                    Box(Wood, 3, 16.5f, 13, 4);
                    Poly(Clay, new(11, 10), new(18, 3), new(21.5f, 6.5f), new(14.5f, 13.5f), new(9.5f, 15));
                    Line(new(11, 10), new(14.5f, 13.5f));
                    break;
                case "merge-wait": // Branches converging below a pending check.
                    Line(new(6, 7), new(6, 11), new(12, 17));
                    Line(new(18, 7), new(18, 11), new(12, 17), new(12, 20));
                    Circle(Paper, 3, 2.5f, 6);
                    Circle(Paper, 15, 2.5f, 6);
                    Circle(Clay, 9, 16, 6);
                    break;
                case "unresolved": // A signpost with both directions still open.
                    Line(new(12, 3), new(12, 21.5f));
                    Poly(Paper, new(3, 7), new(7, 3.5f), new(17, 3.5f), new(17, 10.5f), new(7, 10.5f));
                    Poly(Wood, new(21, 15), new(17, 11.5f), new(7, 11.5f), new(7, 18.5f), new(17, 18.5f));
                    break;
                case "attention":
                case "decision": // Ballot in a decision box.
                    Poly(Paper, new(5, 10), new(19, 10), new(21, 14), new(21, 21), new(3, 21), new(3, 14));
                    Line(new(3, 14), new(21, 14));
                    Poly(Clay, new(7, 5), new(15.5f, 2), new(18, 9), new(9.5f, 12));
                    Line(new(8, 12), new(16, 12));
                    break;
                case "compare-question": // Two sides of a comparison, with a question on top.
                    Poly(Paper, new(3, 4), new(11, 6), new(11, 20.5f), new(3, 18.5f));
                    Poly(Wood, new(11, 6), new(21, 4), new(21, 18.5f), new(11, 20.5f));
                    Line(new(5.5f, 10), new(8.5f, 11));
                    Mark(Sienna, new(14, 9), new(15.5f, 7.5f), new(18, 8), new(18, 10), new(16, 11.5f), new(16, 13));
                    Dot(Sienna, 16, 15.5f);
                    break;
                case "compare-retry": // Two cards and a return arrow.
                    Box(Wood, 3, 4, 9, 12);
                    Box(Paper, 12, 3, 9, 12);
                    Arc(6, 10, 13, 11, 10, 160);
                    Poly(Clay, new(5, 15), new(5.5f, 20), new(10, 17.5f));
                    break;
                case "consensus-issue": // Scales for weighing a disputed point.
                    Line(new(12, 3), new(12, 20.5f));
                    Line(new(7.5f, 20.5f), new(16.5f, 20.5f));
                    Line(new(4, 8.5f), new(20, 6));
                    Poly(Paper, new(6, 8), new(2.5f, 15.5f), new(9.5f, 15.5f));
                    Poly(Clay, new(18, 6.5f), new(14.5f, 13.5f), new(21.5f, 13.5f));
                    break;
                case "consensus-question": // An upright question bubble.
                    Poly(Paper, new(6, 3), new(18, 3), new(21, 6), new(21, 15.5f), new(17, 18), new(10, 18),
                        new(6, 21), new(6, 18), new(3, 15.5f), new(3, 6));
                    Arc(9, 6, 6, 5, 180, 210);
                    Line(new(14.5f, 10), new(12, 11.5f), new(12, 12.5f));
                    Dot(Sienna, 12, 15);
                    break;
                case "consensus-retry": // Circular revision arrow around a draft.
                    Arc(3, 3, 18, 18, -80, 303);
                    Poly(Clay, new(3, 5), new(3, 11), new(8, 7.5f));
                    Box(Paper, 9, 7, 6.5f, 10, 1);
                    Line(new(11, 10), new(13.5f, 10));
                    Line(new(11, 13), new(13.5f, 13));
                    break;
                case "review-question": // Raised hand waiting for an answer.
                    Poly(Paper, new(8, 18), new(3.5f, 13), new(4, 11), new(6.5f, 11), new(8.5f, 13),
                        new(8.5f, 5), new(10.5f, 4), new(12, 5), new(12, 9), new(14, 8), new(19.5f, 10),
                        new(19.5f, 15), new(17, 18));
                    Box(Clay, 8, 17.5f, 9, 3.5f, 0.8f);
                    Mark(Sienna, new(15.5f, 5.5f), new(17, 3));
                    Mark(Sienna, new(19, 6.5f), new(21, 5.5f));
                    break;
                case "review-retry": // A clipboard returned for another review.
                    Box(Paper, 5, 4, 14, 17, 2);
                    Box(Wood, 8.5f, 2.5f, 7, 4, 1);
                    Arc(9, 9, 7.5f, 8, -65, 245);
                    Poly(Clay, new(7.5f, 10), new(11.5f, 10), new(9, 13.5f));
                    break;
                case "build-start": // A green flag marks the start gate.
                    Line(new(5, 3), new(5, 21));
                    Poly(Leaf, new(5, 4), new(12, 4), new(15, 6), new(21, 6), new(17.5f, 11), new(21, 15), new(14, 15), new(11, 13), new(5, 13));
                    Line(new(2.5f, 21), new(9.5f, 21));
                    break;
                case "build-question": // Plan ruler with a decision mark.
                    Poly(Wood, new(3, 17), new(17, 3), new(21, 7), new(7, 21));
                    Line(new(7, 13), new(9, 15));
                    Line(new(11, 9), new(13, 11));
                    Circle(Paper, 12, 11, 9.5f);
                    Arc(15, 12.5f, 3.5f, 3, 180, 220);
                    Line(new(18, 15), new(16.5f, 16.5f));
                    Dot(Sienna, 16.5f, 18.5f);
                    break;
                case "build-drift": // A file has moved away from its baseline.
                    Box(Wood, 3, 3, 11, 15);
                    Poly(Paper, new(10, 6), new(17, 6), new(21, 10), new(21, 21), new(10, 21));
                    Line(new(17, 6), new(17, 10), new(21, 10));
                    Mark(Sienna, new(13, 15), new(18.5f, 15));
                    Mark(Sienna, new(16.5f, 13), new(18.5f, 15), new(16.5f, 17));
                    break;
                case "build-blocked": // A striped barrier across the work.
                    Line(new(6, 13), new(6, 21));
                    Line(new(18, 13), new(18, 21));
                    Box(Wood, 2.5f, 6.5f, 19, 8, 1);
                    Poly(Clay, new(6.5f, 6.5f), new(11, 6.5f), new(7, 14.5f), new(3, 14.5f));
                    Poly(Clay, new(15, 6.5f), new(19.5f, 6.5f), new(15.5f, 14.5f), new(11, 14.5f));
                    break;
                case "build-plan-unresolved": // A broken route through the plan.
                    Poly(Paper, new(3, 5), new(9, 3), new(15, 5), new(21, 3), new(21, 19), new(15, 21), new(9, 19), new(3, 21));
                    Line(new(9, 3), new(9, 19));
                    Line(new(15, 5), new(15, 21));
                    Mark(Sienna, new(5.5f, 13.5f), new(8, 10.5f), new(10.5f, 11.5f));
                    Mark(Sienna, new(14, 14), new(16, 15.5f), new(18.5f, 11));
                    break;
                case "build-unresolved": // Two puzzle pieces with a gap between them.
                    Poly(Leaf, new(2.5f, 5), new(9.5f, 5), new(9.5f, 9), new(13, 9), new(13, 13), new(9.5f, 13), new(9.5f, 17), new(2.5f, 17));
                    Poly(Clay, new(15.5f, 8), new(21.5f, 8), new(21.5f, 20), new(12.5f, 20), new(12.5f, 16), new(15.5f, 16));
                    break;
                case "exit-check": // Door left ajar and an exit arrow.
                    Poly(Paper, new(4, 3), new(14, 3), new(14, 19), new(4, 19));
                    Poly(Wood, new(4, 3), new(11, 6), new(11, 21), new(4, 19));
                    Mark(Sienna, new(14, 12), new(21.5f, 12));
                    Mark(Sienna, new(19, 9.5f), new(21.5f, 12), new(19, 14.5f));
                    break;
                case "failed": // Hazard triangle.
                    Poly(Clay, new(12, 3), new(21.5f, 20), new(2.5f, 20));
                    Mark(Ink, new(12, 9), new(12, 13.5f));
                    Dot(Ink, 12, 17);
                    break;
                case "cancelled": // Stop sign.
                    Poly(Clay, new(8, 3), new(16, 3), new(21, 8), new(21, 16), new(16, 21), new(8, 21), new(3, 16), new(3, 8));
                    Box(Paper, 8.5f, 8.5f, 7, 7, 0.6f);
                    break;
                case "comment-check": // An envelope whose delivery needs checking.
                    Box(Paper, 2.5f, 5, 19, 13, 2);
                    Line(new(3, 7), new(12, 13), new(21, 7));
                    Circle(Clay, 14, 13, 8);
                    Line(new(18, 15), new(18, 17.5f));
                    Dot(Ink, 18, 20);
                    break;
                case "consensus-draft": // A broad pencil for the first draft.
                    Poly(Wood, new(3, 21), new(5, 14), new(10, 19));
                    Poly(Clay, new(5, 14), new(16.5f, 2.5f), new(21.5f, 7.5f), new(10, 19));
                    Line(new(13.5f, 5.5f), new(18.5f, 10.5f));
                    break;
                case "consensus-version": // A clean copy with a tab over the working page.
                    Box(Wood, 3, 5.5f, 12, 16);
                    Box(Paper, 7, 2.5f, 13, 16);
                    Poly(Leaf, new(14, 2.5f), new(18, 2.5f), new(18, 10), new(16, 8.5f), new(14, 10));
                    Line(new(10, 13), new(17, 13));
                    break;
                case "consensus-response": // Opposite arrows for taking turns.
                    Poly(Leaf, new(3, 6), new(15, 6), new(15, 3.5f), new(21, 8.5f), new(15, 13.5f), new(15, 11), new(3, 11));
                    Poly(Wood, new(21, 18), new(9, 18), new(9, 20.5f), new(3, 15.5f), new(9, 10.5f), new(9, 13), new(21, 13));
                    break;
                case "run-auto": // Compass for choosing a direction.
                    Circle(Paper, 3, 3, 18);
                    Poly(Leaf, new(16.5f, 7.5f), new(14, 14), new(7.5f, 16.5f), new(10, 10));
                    Line(new(10, 10), new(14, 14));
                    break;
                case "run-chat": // Two offset conversation bubbles.
                    Poly(Wood, new(10, 9), new(21, 9), new(21, 18), new(18, 18), new(18, 21), new(14, 18), new(10, 18));
                    Poly(Paper, new(3, 3), new(17, 3), new(17, 13), new(9, 13), new(5, 16), new(5, 13), new(3, 13));
                    Mark(Green, new(6, 7), new(14, 7));
                    Line(new(6, 10), new(11, 10));
                    break;
                case "run-design": // Set square.
                    Poly(Paper, new(3, 3), new(21, 21), new(3, 21));
                    Poly(Wood, new(7.5f, 11), new(13, 16.5f), new(7.5f, 16.5f));
                    Line(new(4.5f, 7), new(6, 7));
                    break;
                case "run-jointDesign": // A split view on a shared stand.
                    Box(Paper, 2.5f, 4, 19, 13, 2);
                    Line(new(12, 4), new(12, 17));
                    Line(new(12, 17), new(12, 21));
                    Line(new(7, 21), new(17, 21));
                    Mark(Green, new(6, 12), new(8.5f, 8));
                    Mark(Sienna, new(15.5f, 8), new(18, 12));
                    break;
                case "run-review": // Inspection lens.
                    Circle(Paper, 3, 3, 13);
                    Poly(Leaf, new(13, 15.5f), new(15.5f, 13), new(21, 18.5f), new(18.5f, 21));
                    Mark(Green, new(7, 9.5f), new(9, 11.5f), new(12, 7.5f));
                    break;
                case "run-projectReview": // Folder under inspection.
                    Poly(Wood, new(2.5f, 6), new(8.5f, 6), new(11, 8.5f), new(20.5f, 8.5f), new(20.5f, 19), new(2.5f, 19));
                    Circle(Paper, 9.5f, 9.5f, 9);
                    Line(new(17, 17), new(21.5f, 21.5f));
                    break;
                case "run-implement": // Open-end wrench.
                    Poly(Leaf, new(15, 3), new(11.5f, 6.5f), new(12.5f, 10), new(4, 18.5f), new(5.5f, 21),
                        new(8, 21), new(16.5f, 12.5f), new(20, 12), new(21.5f, 9), new(21, 5.5f), new(17.5f, 9), new(15, 6.5f), new(18, 3.5f));
                    break;
                case "run-agreedBuild": // Building blocks.
                    Box(Wood, 2.5f, 13, 9.5f, 6.5f, 1);
                    Box(Leaf, 12, 13, 9.5f, 6.5f, 1);
                    Box(Paper, 7.25f, 6.5f, 9.5f, 6.5f, 1);
                    Line(new(10, 9.5f), new(14, 9.5f));
                    break;
                case "run-consensusReview": // A ribbon marking a joint review.
                    Poly(Wood, new(7.5f, 12), new(5, 21), new(10, 19.5f), new(12, 22), new(15, 19.5f), new(19, 21), new(16.5f, 12));
                    Circle(Leaf, 5, 2.5f, 14);
                    Mark(Paper, new(8.5f, 9.5f), new(11, 12), new(15.5f, 7.5f));
                    break;
                case "deferred": // A drawer with a pull.
                    Box(Wood, 3, 5, 18, 15, 2);
                    Box(Paper, 5.5f, 8, 13, 8, 1);
                    Line(new(10, 12), new(14, 12));
                    break;
                case "done": // Finished work gets a check seal.
                    Circle(Leaf, 3, 3, 18);
                    Mark(Paper, new(7, 12), new(10.5f, 15.5f), new(17, 8.5f));
                    break;
                case "run": // Generic work activity.
                    Poly(Leaf, new(13, 2.5f), new(5, 13.5f), new(11, 13.5f), new(10, 21.5f), new(19, 10.5f), new(13, 10.5f));
                    break;
                default: // Generic wait for older snapshots and unknown status IDs.
                    Circle(Paper, 3, 3, 18);
                    Line(new(12, 7), new(12, 12), new(15.5f, 14));
                    break;
            }
        }
        finally { g.Restore(state); }
    }
}
