using System;
using System.Collections.Generic;
using System.Data.OleDb;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class XuanNianFileSearchHelper
{
    private const int WM_COPYDATA = 0x004A;
    private const int WM_CLOSE = 0x0010;
    private const int Query2Unicode = 18;
    private const int EverythingIpc = 0x0400;
    private const int IsDbLoaded = 401;
    private const int IsFileInfoIndexed = 411;
    private const int FileSize = 1;
    private const int DateModified = 4;
    private const uint RequestName = 0x00000001;
    private const uint RequestPath = 0x00000002;
    private const uint RequestSize = 0x00000010;
    private const uint RequestDateModified = 0x00000040;
    // Query2 already includes folder/volume flags for every result. Asking for
    // attributes as well makes Everything read them from disk on an unindexed volume.
    private const uint ItemFolderOrVolume = 0x00000003;
    private const uint ResultFields = RequestName | RequestPath | RequestSize | RequestDateModified;
    private const int QueryHeaderBytes = 28;
    private const int ListHeaderBytes = 20;
    private const int ItemBytes = 8;
    private static readonly DateTime UnixEpoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

    [StructLayout(LayoutKind.Sequential)]
    private struct CopyDataStruct
    {
        public IntPtr dwData;
        public int cbData;
        public IntPtr lpData;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr FindWindow(string className, string windowName);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, int message, IntPtr wParam,
        ref CopyDataStruct lParam, uint flags, uint milliseconds, out IntPtr result);

    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, int message, IntPtr wParam,
        IntPtr lParam, uint flags, uint milliseconds, out IntPtr result);

    private static bool? IndexFlag(IntPtr window, int command, int value)
    {
        IntPtr result;
        if (SendMessageTimeout(window, EverythingIpc, new IntPtr(command), new IntPtr(value),
            0x0002, 450, out result) == IntPtr.Zero) return null;
        return result != IntPtr.Zero;
    }

    private static IntPtr FindIndex(string instance)
    {
        string name = "EVERYTHING_TASKBAR_NOTIFICATION";
        if (!string.IsNullOrEmpty(instance)) name += "_(" + instance + ")";
        return FindWindow(name, null);
    }

    private sealed class ResultItem
    {
        public string path { get; set; }
        public string name { get; set; }
        public string directory { get; set; }
        public string kind { get; set; }
        public long? size { get; set; }
        public long? modifiedAt { get; set; }
    }

    private sealed class ResultPayload
    {
        public int total { get; set; }
        public int elapsedMs { get; set; }
        public List<ResultItem> results { get; set; }
    }

    private sealed class SearchWindow : NativeWindow
    {
        private readonly Dictionary<uint, long> startedAt = new Dictionary<uint, long>();
        private volatile uint latestRequest;
        private readonly object outputLock = new object();
        private readonly object catalogLock = new object();

        public SearchWindow()
        {
            CreateHandle(new CreateParams { Caption = "XuanNian File Search IPC" });
        }

        public void Remember(uint requestId, long timestamp)
        {
            lock (startedAt)
            {
                latestRequest = requestId;
                startedAt.Clear();
                startedAt[requestId] = timestamp;
            }
        }

        public void Forget(uint requestId)
        {
            lock (startedAt) startedAt.Remove(requestId);
        }

        private long TakeStartedAt(uint requestId)
        {
            lock (startedAt)
            {
                long value;
                if (!startedAt.TryGetValue(requestId, out value)) return -1;
                startedAt.Remove(requestId);
                return value;
            }
        }

        private void WriteResponse(string prefix, uint requestId, string value)
        {
            string encoded = Convert.ToBase64String(Encoding.UTF8.GetBytes(value ?? string.Empty));
            lock (outputLock)
            {
                Console.WriteLine(prefix + "\t" + requestId + "\t" + encoded);
                Console.Out.Flush();
            }
        }

        public void Probe(uint requestId, string instance)
        {
            // Loading, disconnected and busy are distinct. No whole-index query
            // or process launch is needed just to open the search view.
            IntPtr window = FindIndex(instance);
            bool connected = window != IntPtr.Zero;
            bool? ready = connected ? IndexFlag(window, IsDbLoaded, 0) : false;
            bool size = ready == true && IndexFlag(window, IsFileInfoIndexed, FileSize) == true;
            bool modified = ready == true && IndexFlag(window, IsFileInfoIndexed, DateModified) == true;
            var payload = new { connected = connected, loaded = ready == true, timedOut = ready == null, catalog = true,
                size = size, modified = modified };
            WriteResponse("R", requestId, new JavaScriptSerializer().Serialize(payload));
        }

        public void WriteError(uint requestId, string message)
        {
            WriteResponse("E", requestId, message);
        }

        // Only used while the full index is unresponsive. Query the local
        // Windows catalog by filename. Never request file contents or UNC paths.
        public void SearchCatalog(uint requestId, string query)
        {
            latestRequest = requestId;
            ThreadPool.QueueUserWorkItem(delegate
            {
                lock (catalogLock)
                {
                    if (requestId != latestRequest) return;
                    try
                    {
                        var clock = Stopwatch.StartNew();
                        var rows = new List<ResultItem>();
                        int scanned = 0;
                        using (var db = new OleDbConnection("Provider=Search.CollatorDSO;Extended Properties='Application=Windows'"))
                        using (var cmd = db.CreateCommand())
                        {
                            // Search.CollatorDSO does not bind parameters on SELECT.
                            // The only variable in this fixed query is a quoted string.
                            string term = query.Replace("'", "''");
                            cmd.CommandText = "SELECT TOP 2001 System.ItemUrl, System.FileName, System.Size, " +
                                "System.DateModified, System.FileAttributes FROM SystemIndex WHERE " +
                                "System.ItemUrl LIKE 'file:%' AND System.FileName LIKE '%" + term + "%'";
                            cmd.CommandTimeout = 5;
                            db.Open();
                            using (var reader = cmd.ExecuteReader())
                            {
                                while (reader.Read())
                                {
                                    if (requestId != latestRequest) return;
                                    if (++scanned > 2000) break;
                                    Uri url;
                                    if (!Uri.TryCreate(Convert.ToString(reader[0]), UriKind.Absolute, out url) ||
                                        !url.IsFile || url.IsUnc || !String.IsNullOrEmpty(url.Host)) continue;
                                    string file = url.LocalPath;
                                    if (file.Length < 3 || file[1] != ':' || file[2] != '\\') continue;
                                    string name = Convert.ToString(reader[1]);
                                    if (name.IndexOf(query, StringComparison.OrdinalIgnoreCase) < 0) continue;
                                    bool folder = !reader.IsDBNull(4) && (Convert.ToInt64(reader[4]) & 16) != 0;
                                    rows.Add(new ResultItem {
                                        path = file, directory = Path.GetDirectoryName(file), name = name,
                                        kind = folder ? "folder" : "file",
                                        size = folder || reader.IsDBNull(2) ? (long?)null : Convert.ToInt64(reader[2]),
                                        modifiedAt = reader.IsDBNull(3) ? (long?)null :
                                            (long)(DateTime.SpecifyKind(reader.GetDateTime(3), DateTimeKind.Utc) - UnixEpoch).TotalMilliseconds,
                                    });
                                }
                            }
                        }
                        var result = new { results = rows, truncated = scanned > 2000, elapsedMs = clock.ElapsedMilliseconds };
                        if (requestId == latestRequest) WriteResponse("R", requestId,
                            new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.Serialize(result));
                    }
                    catch (Exception)
                    {
                        if (requestId == latestRequest) WriteError(requestId, "Windows 文件索引暂不可用");
                    }
                }
            });
        }

        protected override void WndProc(ref Message message)
        {
            if (message.Msg == WM_CLOSE)
            {
                DestroyHandle();
                Application.ExitThread();
                return;
            }
            if (message.Msg == WM_COPYDATA)
            {
                CopyDataStruct data = (CopyDataStruct)Marshal.PtrToStructure(message.LParam, typeof(CopyDataStruct));
                uint requestId = unchecked((uint)data.dwData.ToInt64());
                message.Result = new IntPtr(1);
                long started = TakeStartedAt(requestId);
                if (started < 0) return;
                // WM_COPYDATA belongs to the sender. Copy it once and return immediately
                // so the index doesn't wait for our JSON encoder or a full stdout pipe.
                if (data.lpData == IntPtr.Zero || data.cbData < ListHeaderBytes || data.cbData > 32 * 1024 * 1024)
                {
                    WriteError(requestId, "搜索结果格式无效");
                    return;
                }
                byte[] bytes = new byte[data.cbData];
                Marshal.Copy(data.lpData, bytes, 0, bytes.Length);
                ThreadPool.QueueUserWorkItem(delegate
                {
                    if (requestId != latestRequest) return;
                    try
                    {
                        ResultPayload payload = ParseResults(bytes, started);
                        if (requestId != latestRequest) return;
                        var serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                        string json = serializer.Serialize(payload);
                        if (requestId == latestRequest) WriteResponse("R", requestId, json);
                    }
                    catch (Exception error)
                    {
                        if (requestId == latestRequest) WriteError(requestId, error.Message);
                    }
                });
                return;
            }
            base.WndProc(ref message);
        }

        private static ResultPayload ParseResults(byte[] bytes, long started)
        {
            int total = BitConverter.ToInt32(bytes, 0);
            int count = BitConverter.ToInt32(bytes, 4);
            uint requestFlags = BitConverter.ToUInt32(bytes, 12);
            if (count < 0 || count > 2000 || ListHeaderBytes + count * ItemBytes > bytes.Length)
                throw new InvalidDataException("搜索结果数量无效");
            if ((requestFlags & (RequestName | RequestPath)) != (RequestName | RequestPath) || (requestFlags & ~ResultFields) != 0)
                throw new InvalidDataException("搜索结果字段无效");
            List<ResultItem> results = new List<ResultItem>(count);
            for (int index = 0; index < count; index++)
            {
                int itemOffset = ListHeaderBytes + index * ItemBytes;
                uint flags = BitConverter.ToUInt32(bytes, itemOffset);
                int cursor = BitConverter.ToInt32(bytes, itemOffset + 4);
                if (cursor < ListHeaderBytes + count * ItemBytes || cursor >= bytes.Length)
                    throw new InvalidDataException("搜索结果偏移量无效");
                string name = ReadText(bytes, ref cursor);
                string directory = ReadText(bytes, ref cursor);
                long? size = null;
                if ((requestFlags & RequestSize) != 0)
                {
                    long rawSize = BitConverter.ToInt64(bytes, cursor);
                    cursor += 8;
                    if (rawSize >= 0) size = rawSize;
                }
                long? modifiedAt = null;
                if ((requestFlags & RequestDateModified) != 0)
                {
                    long fileTime = BitConverter.ToInt64(bytes, cursor);
                    if (fileTime > 0)
                    {
                        try { modifiedAt = (long)(DateTime.FromFileTimeUtc(fileTime) - UnixEpoch).TotalMilliseconds; }
                        catch (ArgumentOutOfRangeException) { }
                    }
                }
                bool isFolder = (flags & ItemFolderOrVolume) != 0;
                string fullPath = string.IsNullOrEmpty(directory) ? name : Path.Combine(directory, name);
                results.Add(new ResultItem
                {
                    path = fullPath,
                    name = name,
                    directory = directory,
                    kind = isFolder ? "folder" : "file",
                    size = isFolder ? null : size,
                    modifiedAt = modifiedAt,
                });
            }
            double elapsed = (Stopwatch.GetTimestamp() - started) * 1000.0 / Stopwatch.Frequency;
            return new ResultPayload { total = total, elapsedMs = Math.Max(0, (int)Math.Round(elapsed)), results = results };
        }

        private static string ReadText(byte[] bytes, ref int cursor)
        {
            int length = BitConverter.ToInt32(bytes, cursor);
            cursor += 4;
            if (length < 0 || length > 32768 || bytes.Length - cursor < (length + 1) * 2)
                throw new InvalidDataException("搜索结果文本长度无效");
            string value = Encoding.Unicode.GetString(bytes, cursor, length * 2);
            cursor += (length + 1) * 2;
            return value;
        }
    }

    [STAThread]
    private static void Main()
    {
        SearchWindow window = new SearchWindow();
        Thread inputThread = new Thread(delegate() { ReadCommands(window); });
        inputThread.IsBackground = true;
        inputThread.Name = "XuanNian file search input";
        inputThread.Start();
        Console.WriteLine("READY");
        Console.Out.Flush();
        Application.Run();
    }

    private static void ReadCommands(SearchWindow replyWindow)
    {
        string line;
        while ((line = Console.ReadLine()) != null)
        {
            if (line == "EXIT")
            {
                PostMessage(replyWindow.Handle, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                return;
            }
            string[] fields = line.Split('\t');
            uint requestId;
            if (fields.Length < 3 || !uint.TryParse(fields[1], out requestId)) continue;
            try
            {
                string instance = Decode(fields[2]);
                if (fields[0] == "P") { replyWindow.Probe(requestId, instance); continue; }
                if (fields[0] == "W" && fields.Length >= 4) { replyWindow.SearchCatalog(requestId, Decode(fields[3])); continue; }
                if (fields.Length < 8 || fields[0] != "Q") continue;
                string query = Decode(fields[3]);
                string type = fields[4];
                string sort = fields[5];
                string direction = fields[6];
                uint limit;
                if (!uint.TryParse(fields[7], out limit)) limit = 300;
                uint bits = ResultFields;
                if (fields.Length > 8 && fields[8] == "0") bits &= ~RequestSize;
                if (fields.Length > 9 && fields[9] == "0") bits &= ~RequestDateModified;
                SendQuery(replyWindow, requestId, instance, query, type, sort, direction, Math.Max(1, Math.Min(2000, limit)), bits);
            }
            catch (Exception error)
            {
                replyWindow.WriteError(requestId, error.Message);
            }
        }
        PostMessage(replyWindow.Handle, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
    }

    private static string Decode(string value)
    {
        return Encoding.UTF8.GetString(Convert.FromBase64String(value ?? string.Empty));
    }

    private static uint SortValue(string sort, string direction)
    {
        bool descending = string.Equals(direction, "desc", StringComparison.OrdinalIgnoreCase);
        if (sort == "path") return descending ? 4u : 3u;
        if (sort == "size") return descending ? 6u : 5u;
        if (sort == "modified") return descending ? 14u : 13u;
        return descending ? 2u : 1u;
    }

    private static void SendQuery(SearchWindow replyWindow, uint requestId, string instance, string query, string type, string sort, string direction, uint limit, uint bits)
    {
        IntPtr everythingWindow = FindIndex(instance);
        if (everythingWindow == IntPtr.Zero)
        {
            replyWindow.WriteError(requestId, "文件索引进程未运行");
            return;
        }
        string search = query;
        if (type == "file") search = "file: " + search;
        else if (type == "folder") search = "folder: " + search;
        else if (type == "document") search = "ext:txt;md;markdown;rtf;pdf;doc;docx;docm;dot;dotx;dotm;odt;ott;wps;xls;xlsx;xlsm;xlsb;xlt;xltx;xltm;csv;ods;ots;et;ppt;pptx;pptm;pps;ppsx;pot;potx;odp;otp;dps;pages;numbers;key;epub;mobi;azw;azw3;tex;xps;djvu;chm " + search;
        else if (type == "image") search = "ext:jpg;jpeg;jpe;png;gif;bmp;webp;tif;tiff;ico;svg;heic;heif;avif;dng;raw;cr2;nef;arw " + search;
        else if (type == "video") search = "ext:mp4;m4v;mkv;mov;avi;wmv;flv;webm;mpeg;mpg;m2ts;mts;ts;3gp;rm;rmvb;vob;ogv " + search;
        else if (type == "audio") search = "ext:mp3;wav;flac;aac;m4a;ogg;oga;wma;ape;opus;aiff;aif;amr;mid;midi;alac " + search;
        byte[] searchBytes = Encoding.Unicode.GetBytes(search + "\0");
        int queryBytes = QueryHeaderBytes + searchBytes.Length;
        IntPtr queryPointer = Marshal.AllocHGlobal(queryBytes);
        try
        {
            Marshal.WriteInt32(queryPointer, 0, unchecked((int)replyWindow.Handle.ToInt64()));
            Marshal.WriteInt32(queryPointer, 4, unchecked((int)requestId));
            Marshal.WriteInt32(queryPointer, 8, 0);
            Marshal.WriteInt32(queryPointer, 12, 0);
            Marshal.WriteInt32(queryPointer, 16, unchecked((int)limit));
            Marshal.WriteInt32(queryPointer, 20, unchecked((int)bits));
            Marshal.WriteInt32(queryPointer, 24, unchecked((int)SortValue(sort, direction)));
            Marshal.Copy(searchBytes, 0, IntPtr.Add(queryPointer, QueryHeaderBytes), searchBytes.Length);
            CopyDataStruct copyData = new CopyDataStruct
            {
                dwData = new IntPtr(Query2Unicode),
                cbData = queryBytes,
                lpData = queryPointer,
            };
            replyWindow.Remember(requestId, Stopwatch.GetTimestamp());
            // Dispatch is synchronous but results arrive separately. A hung
            // primary must not block commands for the local fallback catalog.
            IntPtr sent;
            if (SendMessageTimeout(everythingWindow, WM_COPYDATA, replyWindow.Handle, ref copyData,
                0x0002, 1500, out sent) == IntPtr.Zero)
            {
                replyWindow.Forget(requestId);
                replyWindow.WriteError(requestId, "INDEX_DISPATCH_TIMEOUT");
            }
            else if (sent == IntPtr.Zero)
            {
                replyWindow.Forget(requestId);
                replyWindow.WriteError(requestId, "文件索引拒绝了搜索请求");
            }
        }
        finally
        {
            Marshal.FreeHGlobal(queryPointer);
        }
    }
}
