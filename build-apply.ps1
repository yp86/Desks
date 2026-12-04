$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.ComponentModel;
using Microsoft.Win32.SafeHandles;

public static class DesksApply {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr sa,uint mode,uint flags,IntPtr template);
  [StructLayout(LayoutKind.Sequential)]
  struct FileInfo { public uint attributes; public longPadding creation,access,write; public uint volume,high,low,links,indexHigh,indexLow; }
  [StructLayout(LayoutKind.Sequential)]
  struct longPadding { public uint low,high; }
  [DllImport("kernel32.dll",SetLastError=true)]
  static extern bool GetFileInformationByHandle(SafeFileHandle file,out FileInfo info);
  [DllImport("kernel32.dll",SetLastError=true)]
  static extern bool SetFileInformationByHandle(SafeFileHandle file,int kind,ref byte value,uint size);
  static SafeFileHandle Checked(string path,uint access,uint mode,bool directory) {
    var h=CreateFile(path,access,directory?3u:1u,IntPtr.Zero,mode,0x00200000u|(directory?0x02000000u:0u),IntPtr.Zero);
    if(h.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
    FileInfo info;
    if(!GetFileInformationByHandle(h,out info) || (info.attributes & 0x400)!=0 ||
       ((info.attributes & 16)!=0)!=directory || (!directory && info.links!=1)) {
      h.Dispose();throw new IOException("Unsupported file or directory link.");
    }
    return h;
  }
  public static void Apply(string root,string relative,string expected,byte[] bytes,bool remove) {
    string file=Path.GetFullPath(Path.Combine(root,relative));
    if(!file.StartsWith(root.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase)) throw new IOException("Invalid target.");
    var held=new Stack<SafeFileHandle>();
    try {
      // Pin the entire directory chain against rename, including ancestors of the project.
      string dir=Path.GetPathRoot(file);
      foreach(string part in Path.GetDirectoryName(file).Substring(dir.Length).Split(new[]{'\\'},StringSplitOptions.RemoveEmptyEntries)) {
        dir=Path.Combine(dir,part);
        if(!Directory.Exists(dir) && !remove && String.IsNullOrEmpty(expected) && dir.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase))
          Directory.CreateDirectory(dir);
        held.Push(Checked(dir,128,3,true));
      }
      using(var h=Checked(file,0x80000000u|(remove?0x10000u:0x40000000u),String.IsNullOrEmpty(expected)?1u:3u,false))
      using(var stream=new FileStream(h,remove?FileAccess.Read:FileAccess.ReadWrite))
      using(var hash=SHA256.Create()) {
        if(!String.IsNullOrEmpty(expected) && BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant()!=expected)
          throw new IOException("Original bytes changed.");
        if(remove) {
          byte yes=1;if(!SetFileInformationByHandle(h,4,ref yes,1)) throw new Win32Exception(Marshal.GetLastWin32Error());
        } else {
          stream.Position=0;stream.Write(bytes,0,bytes.Length);stream.SetLength(bytes.Length);stream.Flush(true);
        }
      }
    } finally {while(held.Count>0) held.Pop().Dispose();}
  }
}
'@
$request = [Console]::ReadLine() | ConvertFrom-Json
# Recovery retires the attempt file before comparing an unfinished apply.
$grant = [IO.File]::Open($request.grant,'Open','Read','None')
try {
  foreach ($file in $request.files) {
    [Console]::WriteLine('ready'); [Console]::Out.Flush()
    if ([Console]::ReadLine() -ne 'apply' -or [IO.File]::Exists($request.grant+'.stop')) { throw 'Application stopped.' }
    [DesksApply]::Apply($request.root,$file.name,$file.before,[Convert]::FromBase64String([string]$file.bytes),$file.remove)
  }
} finally { $grant.Dispose() }

