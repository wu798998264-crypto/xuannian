using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;

// Only inspect the HWND owned by the Electron test instance.
internal static class WindowIconProbe {
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(
    IntPtr hwnd, uint message, UIntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern uint PrivateExtractIcons(
    string file, int index, int width, int height, IntPtr[] icons, uint[] ids, uint count, uint flags);
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr icon);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr LoadImage(
    IntPtr instance, string file, uint type, int width, int height, uint flags);

  // At small sizes a stroke can disappear or the center and orbit can merge.
  // The white mark should always have exactly two 8-connected components.
  static int Components(bool[,] mark, int size) {
    int count = 0;
    var todo = new System.Collections.Generic.Stack<Point>();
    for (int y=0; y<size; y++) for (int x=0; x<size; x++) {
      if (!mark[x,y]) continue;
      count++;
      todo.Push(new Point(x,y));
      mark[x,y]=false;
      while (todo.Count>0) {
        var p=todo.Pop();
        for (int j=p.Y-1; j<=p.Y+1; j++) for (int i=p.X-1; i<=p.X+1; i++) {
          if (i<0 || j<0 || i>=size || j>=size || !mark[i,j]) continue;
          mark[i,j]=false;
          todo.Push(new Point(i,j));
        }
      }
    }
    return count;
  }

  static void Verify(IntPtr icon, string name, string folder, int traySize = 0) {
    if (icon == IntPtr.Zero) throw new Exception("Missing icon: " + name);
    using (Bitmap bitmap = Icon.FromHandle(icon).ToBitmap()) {
      int dark=0, light=0, bright=0, center=0, count=bitmap.Width * bitmap.Height;
      bool[,] mark = new bool[bitmap.Width,bitmap.Height];
      for (int y=0; y<bitmap.Height; y++) for (int x=0; x<bitmap.Width; x++) {
        Color c=bitmap.GetPixel(x,y);
        if (c.A < 144) continue;
        if (traySize>0 && c.R>=134) {
          if (x==0 || y==0 || x==bitmap.Width-1 || y==bitmap.Height-1) throw new Exception("Clipped icon: "+name);
          mark[x,y]=true;
        }
        if (Math.Max(c.R,Math.Max(c.G,c.B)) < 105) dark++;
        if (Math.Min(c.R,Math.Min(c.G,c.B)) > 165) light++;
        if (Math.Min(c.R,Math.Min(c.G,c.B)) > 200) {
          bright++;
          if (x>=traySize/2-1 && x<=traySize/2 && y>=traySize/2-1 && y<=traySize/2) center++;
        }
      }
      if (traySize>0 && (bitmap.Width!=traySize || bitmap.Height!=traySize || center!=4 ||
          Components(mark,traySize)!=2 || bright<count*.145 || dark<count*.42 || (traySize==16 && bright<48)))
        throw new Exception("Windows icon lost its small-size detail: "+name);
      if (!String.IsNullOrEmpty(folder)) bitmap.Save(Path.Combine(folder, name+".png"), System.Drawing.Imaging.ImageFormat.Png);
      Console.WriteLine("{0} actual={1} dark={2} light={3}", name, bitmap.Width, dark, light);
      if (dark < count * .28 || light < count * .06) throw new Exception("Icon lost its foreground or background: " + name);
    }
  }

  static int Main(string[] args) {
    try {
      if (args[0]=="window") {
        IntPtr hwnd=new IntPtr(Int64.Parse(args[1]));
        uint pid;
        if (GetWindowThreadProcessId(hwnd,out pid)==0 || pid!=UInt32.Parse(args[2])) throw new Exception("Expected test window");
        for (uint kind=0; kind<=1; kind++) {
          IntPtr icon;
          if (SendMessageTimeout(hwnd, 0x007f, new UIntPtr(kind), IntPtr.Zero, 2, 2500, out icon)==IntPtr.Zero) throw new Exception("WM_GETICON timeout");
          Verify(icon, args[3]+(kind==0?"-small":"-large"), args.Length>4?args[4]:null);
        }
      } else if (args[0]=="tray" || args[0]=="taskbar") {
        // Match the Windows ICO path in Electron NativeImage::GetHICON.
        foreach (int size in new[]{16,20,24,28,32,36,40,44,48,56,64,80,96,128,256}) {
          IntPtr icon=LoadImage(IntPtr.Zero,args[1],1,size,size,0x10);
          try { Verify(icon,args[0]+"-"+size,args.Length>2?args[2]:null,size); }
          finally { if (icon!=IntPtr.Zero) DestroyIcon(icon); }
        }
      } else if (args[0]=="file") {
        foreach (int size in new[]{16,20,24,28,32,40,48,64,96,128,256}) {
          var icons=new IntPtr[1];
          if (PrivateExtractIcons(args[1],0,size,size,icons,new uint[1],1,0)!=1) throw new Exception("Extraction failed: "+size);
          try { Verify(icons[0], args[2]+"-"+size, args.Length>3?args[3]:null); }
          finally { DestroyIcon(icons[0]); }
        }
      } else throw new Exception("Invalid probe mode");
      return 0;
    } catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
  }
}
