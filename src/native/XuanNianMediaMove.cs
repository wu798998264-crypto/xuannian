using System;
using System.IO;
using System.Runtime.InteropServices;

// Move a verified, private transfer to a name in the same directory. MoveFileW
// never replaces an existing destination. Only the host selects the folder.
internal static class XuanNianMediaMove
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool MoveFileW(string source, string destination);

    private static int Main(string[] args)
    {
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
