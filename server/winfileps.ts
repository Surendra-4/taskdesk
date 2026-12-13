// The PowerShell side of reading a Windows PC's file (server/winfile.ts): the scripts, pure and without imports, so
// the Windows CI job runs them with nothing installed (server/computerimport-ps.test.ts).
/** A Windows path a person may name: absolute (C:\…, \\server\share\…) or ~\… / ~/… (their home). */
export const WIN_FILE = /^([a-zA-Z]:[\\/]|\\\\|~[\\/])[^\0\n\r]{1,1000}$/;
/** Taskdesk's own files there (keys, the device's pairing: `.taskdesk`, the app's `%APPDATA%\\Taskdesk` and
 *  `%LOCALAPPDATA%\\taskdesk`) are never read this way; Windows drops trailing dots and spaces of a name, and an 8.3
 *  short name (`TASKDE~1`) could hide one, so neither is taken. The script checks the resolved path again. */
export const OWN_FILES = /(^|[\\/])\.?taskdesk[. ]*([\\/]|$)|~\d/i;
/** The same rule in PowerShell's regex (.NET, case-insensitive with -match). */
const OWN_PS = String.raw`(^|[\\/])\.?taskdesk[. ]*([\\/]|$)|~\d`;

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

/** The script that puts one file into the parts folder (max bytes; `chunks` line as the import's read). Pure. */
export function readFilePs(token: string, file: string, max: number): string {
  if (!/^[a-f0-9]{16,64}$/.test(token)) throw new Error('bad token');
  if (!WIN_FILE.test(file) || OWN_FILES.test(file)) throw new Error('bad path');
  return `$ErrorActionPreference = 'Stop'
$TAB = [char]9
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(file)}'))
if ($p -match '^~[\\\\/]') { $p = Join-Path $env:USERPROFILE $p.Substring(2) }
$dir = Join-Path ([IO.Path]::GetTempPath()) 'td-import-${token}'
if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { [Console]::Error.WriteLine('not a file'); exit 2 }
$f = Get-Item -LiteralPath $p -Force
if ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) { [Console]::Error.WriteLine('not a file'); exit 2 }
if ($f.FullName -match '${OWN_PS}') { [Console]::Error.WriteLine('Taskdesk''s own files stay on the computer'); exit 4 }
$cur = $f.Directory; while ($cur) { if (($cur.Attributes -band [IO.FileAttributes]::ReparsePoint) -or ($cur.FullName -match '${OWN_PS}')) { [Console]::Error.WriteLine('Taskdesk''s own files stay on the computer'); exit 4 }; $cur = $cur.Parent }
if ($f.Length -gt ${Math.floor(max)}) { [Console]::Error.WriteLine('larger than ${Math.round(max / 1024 / 1024)} MB'); exit 3 }
try {
  $bytes = [IO.File]::ReadAllBytes($f.FullName)
  $buf = New-Object IO.MemoryStream
  $gz = New-Object IO.Compression.GZipStream($buf, [IO.Compression.CompressionMode]::Compress)
  $gz.Write($bytes, 0, $bytes.Length)
  $gz.Close()
  $s = [Convert]::ToBase64String($buf.ToArray())
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $size = 180000
  $count = [Math]::Max(1, [Math]::Ceiling($s.Length / $size))
  for ($i = 0; $i -lt $count; $i++) { $o = $i * $size; [IO.File]::WriteAllText((Join-Path $dir ('part' + $i + '.txt')), $s.Substring($o, [Math]::Min($size, $s.Length - $o))) }
  Write-Output ('chunks' + $TAB + $dir + $TAB + $count + $TAB + $s.Length)
} catch {
  Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
  throw
}
`;
}

/** The script that moves one file to the Recycle Bin (after a full password import). Pure. */
export function recyclePs(file: string): string {
  if (!WIN_FILE.test(file) || OWN_FILES.test(file)) throw new Error('bad path');
  return `$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(file)}'))
if ($p -match '^~[\\\\/]') { $p = Join-Path $env:USERPROFILE $p.Substring(2) }
if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { exit 2 }
$f = Get-Item -LiteralPath $p -Force
if ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 2 }
if ($f.FullName -match '${OWN_PS}') { exit 4 }
$cur = $f.Directory; while ($cur) { if (($cur.Attributes -band [IO.FileAttributes]::ReparsePoint) -or ($cur.FullName -match '${OWN_PS}')) { exit 4 }; $cur = $cur.Parent }
Add-Type -AssemblyName Microsoft.VisualBasic
[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($f.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin')
`;
}

