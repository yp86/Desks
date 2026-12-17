using System.Text.RegularExpressions;
using System.Text.Json;

namespace Desks;

internal static class PatternAnalysis
{
    private static string Normalize(string text) => Regex.Replace(text, @"\s+", " ").Trim();

    public static string Prompt(string dir, int count) => $$"""
        이 프로젝트에서 사용자가 서로 다른 공책에서 반복해 내린 판단을 찾아 "작업 방식 패턴"으로 정리해 주세요.

        자료는 요청 시점에 고정한 사본이에요. 아래 폴더의 파일만 읽어 주세요.
        폴더: {{dir}}
        - index.json: 공책 목록과 건네기 집계
        - decisions.json: 지금 유효한 프로젝트 결정 전문(id, version, text)
        - notebook-1.json ~ notebook-{{count}}.json: 공책별 사용자 글

        규칙
        - 항목 하나는 서로 다른 공책 3권 이상에서 같은 상황에 같은 판단이 나타나야 해요. 한 공책에서 여러 번 강조한 지시는 한 사례예요.
        - 근거는 공책 파일의 items[].id가 있는 사용자 글에서만 고르고, 인용문은 그 글에 있는 문장을 그대로 옮겨 주세요.
        - context에 붙은 AI 기록(contextOnly)은 사용자의 판단을 이해하는 용도로만 읽고 근거로 쓰지 마세요.
        - 반대 사례가 있으면 적용 상황을 좁혀 보고, 그래도 엇갈리면 빼 주세요.
        - 각 항목은 "어떤 상황에서 어떻게 한다" 한 문장으로, 사용자가 쓰는 언어로 적어 주세요.
        - decisions.json의 프로젝트 결정과 겹치는 항목에는 overlapDecisionId에 그 결정의 ID를 적어 주세요. 겹치지 않으면 null이에요.

        답변은 JSON 하나만 주세요. 반복된 판단이 없으면 items를 빈 배열로 두세요.
        {"items":[{"text":"…","evidence":[{"entryId":"…","quote":"…"}],"overlapDecisionId":null}]}
        """;

    public static JObject? ParseAnswer(string text)
    {
        var fenced = Regex.Match(text, @"\x60{3}(?:json)?\s*([\s\S]*?)\x60{3}", RegexOptions.IgnoreCase);
        foreach (var candidate in new[] { fenced.Groups[1].Value.Trim(), text.Trim() })
        {
            if (candidate == "") continue;
            try
            {
                using var json = JsonDocument.Parse(candidate);
                if (TryParse(candidate) is JObject result && result["items"] is JArray) return result;
            }
            catch (JsonException) { }
        }
        return null;
    }

    public static JObject Verify(JObject result, JObject materials, List<JObject> decisions)
    {
        var source = new Dictionary<string, (string Owner, string Text)>();
        foreach (var book in materials.Rows("notebooks"))
            foreach (var item in book.Rows("items")) source[item.Str("id")] = (book.Str("deskId"), Normalize(item.Str("text")));
        var listed = materials.Strings("evidenceIds").Except(materials.Strings("contextOnlyIds")).ToHashSet();
        var byId = decisions.ToDictionary(d => d.Str("id"));
        var byText = decisions.GroupBy(d => Normalize(d.Str("text"))).ToDictionary(g => g.Key, g => g.Last());
        var items = new JArray();
        var excluded = new JArray();
        var overlaps = new JArray();
        int validEvidence = 0;
        foreach (var candidate in result.ArrayOf("items").Take(50))
        {
            string text = candidate.Str("text").Trim();
            if (text.Length is 0 or > 1000)
            {
                excluded.Add(Obj(new { text = text.Clip(200), reason = "invalid" }));
                continue;
            }
            var seen = new HashSet<string>();
            var evidence = new JArray();
            foreach (var entry in candidate.ArrayOf("evidence").Take(50))
            {
                string entryId = entry.Str("entryId"), quote = entry.Str("quote").Trim();
                if (!listed.Contains(entryId) || !source.TryGetValue(entryId, out var doc) || quote.Length is 0 or > 2000 ||
                    !doc.Text.Contains(Normalize(quote)) || !seen.Add(entryId)) continue;
                evidence.Add(Obj(new { entryId, quote }));
            }
            validEvidence += evidence.Count;
            int notebooks = seen.Select(id => source[id].Owner).Distinct().Count();
            if (notebooks < 3) { excluded.Add(Obj(new { text, reason = "notebooks", notebooks })); continue; }
            var decision = byId.GetValueOrDefault(candidate.Str("overlapDecisionId")) ?? byText.GetValueOrDefault(Normalize(text));
            if (decision != null)
            {
                overlaps.Add(Obj(new { text, decisionId = decision["id"], decisionVersion = decision["version"] }));
                continue;
            }
            items.Add(Obj(new { text, evidence }));
        }
        return Obj(new { candidates = result.ArrayOf("items").Count, validEvidence, items, overlaps, excluded });
    }

    // A user edit may keep, move or drop existing evidence, never fabricate a quote.
    public static JArray Edit(JObject data, JObject? latest)
    {
        if (data["items"] is not JArray items) throw new DeskError("작업 방식 항목을 확인해 주세요.");
        var prior = latest.Rows("items").ToDictionary(item => item.Str("id"));
        var known = prior.Values.SelectMany(item => item.Rows("evidence")).Select(e => (e.Str("entryId"), e.Str("quote"))).ToHashSet();
        return new JArray(items.Select(item =>
        {
            var own = prior.GetValueOrDefault(item.Str("id")).Rows("evidence").ToList();
            var evidence = new JArray();
            var seen = new HashSet<(string, string)>();
            foreach (var e in item.Rows("evidence"))
            {
                string entryId = e.Str("entryId");
                var quote = e.Text("quote") ?? own.FirstOrDefault(old => old.Text("entryId") == entryId).Text("quote");
                if (quote == null || !known.Contains((entryId, quote)) || !seen.Add((entryId, quote))) continue;
                evidence.Add(Obj(new { entryId, quote }));
            }
            return Obj(new { id = item.Text("id"), text = item.Text("text"), evidence });
        }));
    }
}
