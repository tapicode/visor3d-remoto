$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class Grupo {
  [StructLayout(LayoutKind.Sequential)] public struct Basica { public long a; public long b; public uint Banderas; public UIntPtr c; public UIntPtr d; public uint e; public UIntPtr f; public uint g; public uint h; }
  [StructLayout(LayoutKind.Sequential)] public struct Contadores { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] public struct Ampliada { public Basica Basica; public Contadores io; public UIntPtr a, b, c, d; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr j, int clase, ref Ampliada i, int largo);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  public static bool Encerrar() {
    IntPtr j = CreateJobObject(IntPtr.Zero, null);
    Ampliada i = new Ampliada();
    i.Basica.Banderas = 0x2000;
    return SetInformationJobObject(j, 9, ref i, Marshal.SizeOf(i)) && AssignProcessToJobObject(j, GetCurrentProcess());
  }
}
"@
if (-not [Grupo]::Encerrar()) { [Console]::Error.WriteLine('No pude encerrar el script; no se ejecuta.'); exit 125 }
$p = New-Object System.Diagnostics.ProcessStartInfo
if ($env:V3D_TIPO -eq 'node') {
  $p.FileName = $env:V3D_NODE
  $p.Arguments = '"' + $env:V3D_SCRIPT + '"'
} elseif ($env:V3D_TIPO -eq 'cmd') {
  $p.FileName = Join-Path $env:SystemRoot 'System32\cmd.exe'
  $p.Arguments = '/d /s /c ""' + $env:V3D_SCRIPT + '""'
} else {
  $p.FileName = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $p.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $global:LASTEXITCODE=0; try { & $env:V3D_SCRIPT } catch { [Console]::Error.WriteLine($_.ToString()); exit 1 }; exit $LASTEXITCODE"'
}
$p.UseShellExecute = $false
$h = [System.Diagnostics.Process]::Start($p)
$h.WaitForExit()
exit $h.ExitCode
