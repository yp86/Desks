namespace Desks;

internal static class RepositoryIdentity
{
    public static string Identity(string folder, string gitDir, string commonDir) =>
        string.Join('|', new[] { folder, gitDir, commonDir }.Select(path => FileIdentity.Get(path) is { Directory: true } id
            ? id.RepositoryId : throw new DirectoryNotFoundException()));

    public static string Verify(JObject? repo, string language)
    {
        string folder = repo.Str("folder");
        try
        {
            if (folder.Length == 0 || !FileIdentity.Get(folder).At(folder)) throw new IOException();
            string gitDir = Path.Combine(folder, ".git");
            if (!Directory.Exists(gitDir))
            {
                string link = File.ReadAllText(gitDir).TrimEnd();
                if (!link.StartsWith("gitdir: ", StringComparison.Ordinal) || link.Contains('\n')) throw new IOException();
                gitDir = Path.GetFullPath(link[8..], folder);
            }
            gitDir = FileIdentity.Get(gitDir).Actual;
            string commonDir = gitDir;
            try { commonDir = Path.GetFullPath(File.ReadAllText(Path.Combine(gitDir, "commondir")).TrimEnd(), gitDir); }
            catch (FileNotFoundException) { }
            commonDir = FileIdentity.Get(commonDir).Actual;
            if (!FileNames.Comparer.Equals(gitDir, repo.Text("gitDir")) ||
                !FileNames.Comparer.Equals(commonDir, repo.Text("commonDir")) ||
                Identity(folder, gitDir, commonDir) != repo.Text("identity")) throw new IOException();
            return folder;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException)
        {
            throw new DeskError(Messages.Format(language, "등록한 저장소 폴더를 찾을 수 없거나 다른 저장소로 교체되었어요. {folder}", new { folder }));
        }
    }
}
