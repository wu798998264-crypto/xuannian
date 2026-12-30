// Installer-only helper. Never writes to an existing user file. Each backup
// has its own manifest and file tree, independent of the installation folder.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

internal static class XuanNianUpgrade {
    public sealed class Entry {
        public string Root { get; set; }
        public string Relative { get; set; }
        public string Hash { get; set; }
        public long Bytes { get; set; }
    }
    public sealed class Snapshot {
        public int Format { get; set; }
        public string Version { get; set; }
        public Dictionary<string,string> Roots { get; set; }
        public List<Entry> Files { get; set; }
    }
    static readonly string[] Names = {
        "xuannian-data.json", "xuannian-records.json", "xuannian-migration-state.json",
        "xuannian-media-download-history.json", "login-preference.json"
    };
    static readonly string[] Folders = { "xuannian-assets", "clipboard-images", "screenshots" };
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = Int32.MaxValue, RecursionLimit = 256 };
    static readonly StringComparer Paths = StringComparer.OrdinalIgnoreCase;
    static string AppData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
    static string Vault = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "XuanNian", "UpgradeBackups");
    static string Install;
    // Opt in per installer process, never accept an arbitrary directory. A
    // relocated profile can use its own fixed NTFS volume when C: is full.
    static string BackupVault(string drive) {
        if (String.IsNullOrEmpty(drive)) return Vault;
        if (!System.Text.RegularExpressions.Regex.IsMatch(drive, @"\A[A-Za-z]:\z"))
            throw new InvalidDataException("Expected one drive letter");
        var volume = new DriveInfo(drive);
        string profile = PhysicalRoot(Path.Combine(AppData, "玄念"));
        if (volume.DriveType != DriveType.Fixed || !Paths.Equals(volume.DriveFormat, "NTFS") ||
            !Paths.Equals(Path.GetPathRoot(profile), volume.RootDirectory.FullName))
            throw new IOException("Only the local profile volume is allowed");
        var user = WindowsIdentity.GetCurrent().User;
        string parent = volume.RootDirectory.FullName;
#if UPGRADE_TEST
        parent = Path.GetDirectoryName(AppData);
#endif
        string dir = Path.Combine(parent, "XuanNian-LocalBackups-" + user.Value);
        if (Under(dir, profile) || Under(profile, dir) || Under(dir, Install) || Under(Install, dir))
            throw new IOException("Backup must be independent");
        var acl = new DirectorySecurity();
        acl.SetOwner(user);
        acl.SetAccessRuleProtection(true, false);
        acl.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl,
            InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        Directory.CreateDirectory(dir, acl);
        NoLink(dir);
        var actual = Directory.GetAccessControl(dir);
        if (!Paths.Equals(PhysicalRoot(dir), dir) || !actual.AreAccessRulesProtected ||
            !user.Equals(actual.GetOwner(typeof(SecurityIdentifier))))
            throw new IOException("Backup directory must be private");
        var rules = actual.GetAccessRules(true, true, typeof(SecurityIdentifier));
        if (rules.Count != 1) throw new IOException("Unexpected backup permissions");
        var rule = (FileSystemAccessRule)rules[0];
        if (!user.Equals(rule.IdentityReference) || rule.AccessControlType != AccessControlType.Allow ||
            rule.FileSystemRights != FileSystemRights.FullControl || rule.PropagationFlags != PropagationFlags.None ||
            rule.InheritanceFlags != (InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit))
            throw new IOException("Unexpected backup permissions");
        return dir;
    }
    static string RegistryRoot() {
#if UPGRADE_TEST
        return Environment.GetEnvironmentVariable("XN_TEST_STORAGE");
#else
        return Registry.GetValue(@"HKEY_CURRENT_USER\Software\XuanNian2.0", "StoragePath", "") as string;
#endif
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFile(string name, uint access, FileShare share, IntPtr security, FileMode mode, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder result, uint size, uint flags);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateHardLink(string newName, string existing, IntPtr security);

    static string PhysicalRoot(string dir) {
        using (var handle = CreateFile(dir, 0, FileShare.ReadWrite | FileShare.Delete, IntPtr.Zero, FileMode.Open, 0x02000000, IntPtr.Zero)) {
            if (handle.IsInvalid) throw new IOException("Cannot open data directory");
            var output = new StringBuilder(32768);
            uint n = GetFinalPathNameByHandle(handle, output, (uint)output.Capacity, 0);
            if (n == 0 || n >= output.Capacity) throw new IOException("Cannot resolve data directory");
            string result = output.ToString();
            if (result.StartsWith(@"\\?\UNC\")) result = @"\\" + result.Substring(8);
            else if (result.StartsWith(@"\\?\")) result = result.Substring(4);
            return Path.GetFullPath(result);
        }
    }
    static bool Under(string candidate, string parent) {
        string a = Path.GetFullPath(candidate).TrimEnd('\\') + "\\";
        string b = Path.GetFullPath(parent).TrimEnd('\\') + "\\";
        return a.StartsWith(b, StringComparison.OrdinalIgnoreCase);
    }
    static bool Exists(string name) {
        try { File.GetAttributes(name); return true; }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
    }
    static void NoLink(string file) {
        if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("Nested symbolic link in data tree");
    }
    static string Digest(string file) {
        NoLink(file);
        using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read, 131072, FileOptions.SequentialScan))
        using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "");
    }
    static void WriteNew(string path, string text) {
        byte[] bytes = new UTF8Encoding(false).GetBytes(text);
        using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
            stream.Write(bytes, 0, bytes.Length);
            stream.Flush(true);
        }
    }
    static Dictionary<string,object> ReadObject(string file) {
        var value = Json.DeserializeObject(File.ReadAllText(file, new UTF8Encoding(false, true))) as Dictionary<string,object>;
        if (value == null) throw new InvalidDataException("Invalid data object");
        return value;
    }
    static IEnumerable<string> Walk(string dir) {
        NoLink(dir);
        foreach (var item in Directory.EnumerateFileSystemEntries(dir)) {
            NoLink(item);
            if ((File.GetAttributes(item) & FileAttributes.Directory) != 0) {
                foreach (var file in Walk(item)) yield return file;
            } else yield return item;
        }
    }
    static IEnumerable<string> UserFiles(string root) {
        foreach (var name in Names) {
            var file = Path.Combine(root, name);
            if (Exists(file)) yield return file;
            if (Exists(file + ".bak")) yield return file + ".bak";
        }
        foreach (var folder in Folders) {
            var dir = Path.Combine(root, folder);
            if (Exists(dir)) foreach (var file in Walk(dir)) yield return file;
        }
    }
    static void AddRoot(Dictionary<string,string> roots, string key, string dir, bool required) {
        if (String.IsNullOrWhiteSpace(dir) || !Path.IsPathRooted(dir)) return;
        if (!Exists(dir)) {
            if (required) throw new IOException("Configured storage is offline");
            return;
        }
        var real = PhysicalRoot(dir);
        foreach (var existing in roots.Values) if (Paths.Equals(existing, real)) return;
        if (Under(real, Install) || Under(real, Vault) || Under(Vault, real)) throw new IOException("Data must be outside the installation and backup folders");
        roots.Add(key, real);
    }
    static Dictionary<string,string> UserRoots() {
        var roots = new Dictionary<string,string>();
        AddRoot(roots, "stable", Path.Combine(AppData, "玄念"), false);
        AddRoot(roots, "legacy", Path.Combine(AppData, "xuannian"), false);
        AddRoot(roots, "custom", RegistryRoot(), false);
        foreach (var item in new Dictionary<string,string>(roots)) {
            var file = Path.Combine(item.Value, Names[0]);
            if (!Exists(file)) {
                if (!Exists(file + ".bak")) continue;
                file += ".bak";
            }
            NoLink(file);
            var data = ReadObject(file);
            object settings, storage;
            if (data.TryGetValue("settings", out settings) && settings is Dictionary<string,object> &&
                ((Dictionary<string,object>)settings).TryGetValue("storagePath", out storage))
                AddRoot(roots, item.Key + "-storage", storage as string, item.Key == "stable");
        }
        return roots;
    }
    static string Relative(string dir, string file) {
        if (!Under(file, dir)) throw new IOException("Unexpected file outside profile");
        return file.Substring(dir.TrimEnd('\\').Length + 1);
    }
    static void CheckUnchanged(Snapshot snapshot) {
        var expected = new Dictionary<string,Entry>(Paths);
        foreach (var item in snapshot.Files) expected.Add(Path.Combine(snapshot.Roots[item.Root], item.Relative), item);
        foreach (var root in snapshot.Roots.Values) {
            foreach (var file in UserFiles(root)) {
                Entry entry;
                if (!expected.TryGetValue(file, out entry) || Digest(file) != entry.Hash) throw new IOException("User data changed during backup");
                expected.Remove(file);
            }
        }
        if (expected.Count != 0) throw new IOException("A file disappeared while backing up");
    }
    static void Prepare(string ticket, string version) {
        if (Under(Vault, Install)) throw new IOException("Unsafe backup location");
        var snapshot = new Snapshot { Format = 1, Version = version, Roots = UserRoots(), Files = new List<Entry>() };
        Directory.CreateDirectory(Vault);
        NoLink(Vault);
        var previous = Directory.GetDirectories(Vault, "checked-*");
        Array.Sort(previous, StringComparer.Ordinal);
        string prior = null;
        for (int i = previous.Length - 1; i >= 0; --i) {
            NoLink(previous[i]);
            if (File.Exists(Path.Combine(previous[i], "verified.ok"))) { prior = previous[i]; break; }
        }
        string name = "checked-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmss-fff") + "-" + Guid.NewGuid().ToString("N").Substring(0, 8);
        string backup = Path.Combine(Vault, name);
        Directory.CreateDirectory(backup);
        foreach (var root in snapshot.Roots) {
            foreach (var source in UserFiles(root.Value)) {
                string relative = Relative(root.Value, source);
                var entry = new Entry { Root = root.Key, Relative = relative, Hash = Digest(source), Bytes = new FileInfo(source).Length };
                string dest = Path.Combine(backup, root.Key, relative);
                Directory.CreateDirectory(Path.GetDirectoryName(dest));
                // Only link two already isolated backup copies. A live data file
                // must never share a file ID with a backup.
                string old = prior == null ? null : Path.Combine(prior, root.Key, relative);
                bool linked = old != null && File.Exists(old) && new FileInfo(old).Length == entry.Bytes &&
                    Digest(old) == entry.Hash && CreateHardLink(dest, old, IntPtr.Zero);
                if (!linked) File.Copy(source, dest, false);
                if (Digest(dest) != entry.Hash) throw new IOException("Backup checksum mismatch");
                snapshot.Files.Add(entry);
            }
        }
        CheckUnchanged(snapshot);
        string manifest = Path.Combine(backup, "manifest.json");
        WriteNew(manifest, Json.Serialize(snapshot));
        WriteNew(ticket, name + "\n" + Digest(manifest));
    }
    static void Verify(string ticket) {
        var lines = File.ReadAllLines(ticket);
        if (lines.Length != 2 || !System.Text.RegularExpressions.Regex.IsMatch(lines[0], @"^checked-\d{8}-\d{6}-\d{3}-[a-f0-9]{8}$"))
            throw new InvalidDataException("Unexpected upgrade ticket");
        var backup = Path.Combine(Vault, lines[0]);
        string manifest = Path.Combine(backup, "manifest.json");
        if (Digest(manifest) != lines[1]) throw new InvalidDataException("Manifest changed");
        var snapshot = Json.Deserialize<Snapshot>(File.ReadAllText(manifest));
        if (snapshot.Format != 1) throw new InvalidDataException("Unknown snapshot");
        int restored = 0;
        foreach (var entry in snapshot.Files) {
            var root = snapshot.Roots[entry.Root];
            if (!Paths.Equals(PhysicalRoot(root), root)) throw new IOException("Data root changed during installation");
            string target = Path.Combine(root, entry.Relative);
            if (!Under(target, root) || Under(target, Install)) throw new IOException("Unsafe restoration path");
            if (!Exists(target)) {
                string copy = Path.Combine(backup, entry.Root, entry.Relative);
                if (Digest(copy) != entry.Hash) throw new IOException("Invalid recovery copy");
                string dir = Path.GetDirectoryName(target);
                Directory.CreateDirectory(dir);
                if (!Under(PhysicalRoot(dir), root)) throw new IOException("Changed attachment folder");
                string temp = target + ".recover-" + Guid.NewGuid().ToString("N").Substring(0, 8);
                File.Copy(copy, temp, false);
                if (Digest(temp) != entry.Hash) throw new IOException("Restoration checksum mismatch");
                File.Move(temp, target);
                ++restored;
            }
            if (Digest(target) != entry.Hash) throw new IOException("Existing user file has changed. Both versions were retained.");
        }
        WriteNew(Path.Combine(backup, "verified.ok"), "Verified=" + snapshot.Files.Count + "\nRestored=" + restored + "\n");
    }
    public static int Main(string[] args) {
        if (args.Length != 4) return 2;
        try {
#if UPGRADE_TEST
            AppData = Environment.GetEnvironmentVariable("XN_TEST_APPDATA");
            Vault = Environment.GetEnvironmentVariable("XN_TEST_VAULT");
            if (String.IsNullOrWhiteSpace(AppData) || String.IsNullOrWhiteSpace(Vault)) return 3;
#endif
            Install = Path.GetFullPath(args[3]);
            if (Directory.Exists(Install)) Install = PhysicalRoot(Install);
            Vault = BackupVault(Environment.GetEnvironmentVariable("XUANNIAN_UPGRADE_BACKUP_DRIVE"));
            if (args[0] == "prepare") {
#if !UPGRADE_TEST
                // Never taskkill a running editor. An automatic update may take
                // a moment to finish saving the final clipboard journal.
                for (int i = 0; i < 40 && Process.GetProcessesByName("玄念").Length > 0; ++i) Thread.Sleep(250);
                if (Process.GetProcessesByName("玄念").Length > 0) return 10;
#endif
                Prepare(args[1], args[2]);
            } else if (args[0] == "verify") Verify(args[1]);
            else return 2;
            return 0;
        } catch (Exception error) {
            try {
                Directory.CreateDirectory(Vault);
                File.AppendAllText(Path.Combine(Vault, "upgrade-errors.log"), DateTime.UtcNow.ToString("o") + " " +
                    args[0] + " " + error.GetType().Name + " " + error.HResult + "\n");
            } catch {}
            return 1;
        }
    }
}
