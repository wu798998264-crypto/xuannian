using System;
using System.IO;
using System.Text.RegularExpressions;
using System.Runtime.InteropServices;

// Move a verified, private transfer to a name in the same directory. MoveFileW
// never replaces an existing destination. Only the host selects the folder.
internal static class XuanNianMediaMove
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool MoveFileW(string source, string destination);

    // A separate operation for large local media files. Zero flags prohibit
    // replacement and cross-volume copies. Never relax the private .part
    // publication rules below.
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool MoveFileExW(string source, string destination, uint flags);

    private static bool IsLocalPath(string path)
    {
        // Path.GetFullPath expands valid DOS aliases such as ADMINI~1.
        // Validate each component instead of comparing two spellings.
        if (!Regex.IsMatch(path, @"^[a-zA-Z]:\\")) return false;
        foreach (string part in path.Substring(3).Split('\\')) {
            if (part.Length == 0 || part.EndsWith(".") || part.EndsWith(" ") ||
                part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return false;
        }
        return true;
    }

    private static int Relocate(string source, string target)
    {
        try {
            if (!IsLocalPath(source) || !IsLocalPath(target) ||
                (File.GetAttributes(source) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0) return 87;
            string name = Path.GetFileName(source);
            string ext = Path.GetExtension(name);
            string stem = Path.GetFileNameWithoutExtension(name);
            string pattern = "^" + Regex.Escape(stem) + @"(?: \([0-9]+\))?" + Regex.Escape(ext) + "$";
            if (!Regex.IsMatch(ext, @"^\.(mp4|mov|m4v|mkv|webm|avi|wmv|flv|mpeg|mpg|ts|m2ts|mp3|wav|m4a|aac|flac|ogg|oga|opus|wma|aiff|ape)$", RegexOptions.IgnoreCase) ||
                !Regex.IsMatch(Path.GetFileName(target), pattern)) return 87;
            if (MoveFileExW(source, target, 0)) return 0;
            int error = Marshal.GetLastWin32Error();
            return error == 0 ? 1 : error;
        } catch { return 87; }
    }

    private static int Main(string[] args)
    {
        if (args.Length == 3 && args[0] == "--move-library") return Relocate(args[1], args[2]);
        if (args.Length != 2) return 87;
        string source = args[0], name = args[1];
        int split = source.LastIndexOf('\\');
        if (split < 3 || !source.StartsWith(@"\\?\", StringComparison.Ordinal) ||
            name.Length == 0 || name.Length > 255 || name.EndsWith(".") || name.EndsWith(" ") ||
            name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return 87;
        string part = source.Substring(split + 1);
        const string prefix = ".xuannian-";
        Guid id;
        if (part.Length != prefix.Length + 36 + 5 || !part.StartsWith(prefix, StringComparison.Ordinal) ||
            !part.EndsWith(".part", StringComparison.Ordinal) ||
            !Guid.TryParseExact(part.Substring(prefix.Length, 36), "D", out id)) return 87;
        string destination = source.Substring(0, split + 1) + name;
        if (MoveFileW(source, destination)) return 0;
        int error = Marshal.GetLastWin32Error();
        return error == 0 ? 1 : error;
    }
}
