/** Windows desktop confirmation for a batch of original upload names. */
import { execFile } from 'node:child_process'
import { join } from 'node:path'

// Only display text crosses stdin. Never interpolate the file name into PowerShell or XAML.
async function windows(script: string, data: Uint8Array, timeout: number, signal?: AbortSignal): Promise<string> {
  const root = process.env.SystemRoot
  if (process.platform !== 'win32' || !root) throw new Error('Windows required')
  const command = Buffer.from("$ErrorActionPreference='Stop'\n" + script, 'utf16le').toString('base64')
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(SystemRoot|windir|TEMP|TMP|USERPROFILE|LOCALAPPDATA|APPDATA|ProgramFiles|SystemDrive)$/iu.test(key)))
  return new Promise((resolve, reject) => {
    const child = execFile(join(root, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', command],
      { windowsHide: true, env, timeout, signal, maxBuffer: 64 * 1024, encoding: 'utf8' },
      (error, stdout) => {
        if (error) reject(new Error('Local document check unavailable'))
        else resolve(stdout)
      })
    child.stdin?.on('error', () => child.kill())
    child.stdin?.end(data)
  })
}

const dialog = String.raw`
Add-Type -AssemblyName PresentationFramework
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$info = [Console]::In.ReadToEnd() | ConvertFrom-Json
$window = [Windows.Markup.XamlReader]::Parse(@'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
 Title="小铀助手 · 文档密级确认" Width="540" SizeToContent="Height" ResizeMode="NoResize"
 WindowStartupLocation="CenterScreen" Background="White" FontFamily="Microsoft YaHei UI" FontSize="14" Topmost="True">
 <StackPanel Margin="24,20">
  <TextBlock Name="Destination" Foreground="#54636A" FontSize="13"/>
  <TextBlock Margin="0,6,0,14" FontSize="17" FontWeight="SemiBold">仅允许添加非密文件</TextBlock>
  <Border Background="#F2F5F6" Padding="10,8"><DockPanel>
    <TextBlock DockPanel.Dock="Right" Width="94">密级确认</TextBlock><TextBlock>文件名称</TextBlock>
  </DockPanel></Border>
  <ScrollViewer MaxHeight="310" VerticalScrollBarVisibility="Auto"><StackPanel Name="Rows"/></ScrollViewer>
  <TextBlock Margin="0,14,0,0" Foreground="#54636A">请核实文件实际密级。仅添加已勾选的文件。</TextBlock>
  <StackPanel Orientation="Horizontal" HorizontalAlignment="Right" Margin="0,18,0,0">
   <Button IsCancel="True" Width="82" Height="34" Background="White" BorderBrush="#B4B9BD">取消</Button>
   <Button Name="Submit" IsEnabled="False" Width="132" Margin="10,0,0,0" Height="34" Background="#00695C" Foreground="White" BorderThickness="0">确认添加 (0)</Button>
  </StackPanel>
 </StackPanel>
</Window>
'@)
$window.FindName('Destination').Text = $info.destination
$submit = $window.FindName('Submit')
$checks = @()
$update = {
  $count = @($checks | Where-Object { $_.IsChecked }).Count
  $submit.IsEnabled = $count -gt 0
  $submit.Content = '确认添加 (' + $count + ')'
}
foreach ($item in $info.rows) {
  $row = [Windows.Controls.DockPanel]::new()
  $row.Margin = '10,12,0,10'
  $name = [Windows.Controls.TextBlock]::new()
  $name.TextWrapping = 'Wrap'
  $name.Text = $item.name
  $name.Margin = '0,0,12,0'
  $box = [Windows.Controls.CheckBox]::new()
  $box.Width = 104
  $box.Content = '确认非密'
  $box.VerticalAlignment = 'Center'
  $box.IsEnabled = !$item.reason
  if ($item.reason) { $box.Content = '已拦截'; $name.Foreground = '#AE2929' }
  $box.Add_Checked($update)
  $box.Add_Unchecked($update)
  $checks += $box
  [Windows.Controls.DockPanel]::SetDock($box,'Right')
  $null = $row.Children.Add($box)
  $null = $row.Children.Add($name)
  $null = $window.FindName('Rows').Children.Add($row)
}
$submit.Add_Click({ $window.DialogResult = $true })
$indices = @()
if ($window.ShowDialog()) {
  for ($i=0; $i -lt $checks.Count; $i++) {
    if ($checks[$i].IsChecked -and $checks[$i].IsEnabled) { $indices += $i }
  }
}
[Console]::Write(($indices -join ','))
`

/**
 * Show the Windows selection dialog without opening any files.
 * @param rows - Original file names and disabled rows.
 * @param destination - Host application operation.
 * @param signal - Selection lifetime.
 * @returns Indexes checked in this dialog, empty on cancel.
 */
export async function confirmDocument(
  rows: readonly { name: string; reason: string | null }[],
  destination: string,
  signal?: AbortSignal,
): Promise<number[]> {
  const answer = await windows(dialog, Buffer.from(JSON.stringify({ rows, destination })), 180_000, signal)
  return /^\d+(,\d+)*$/u.test(answer) ? answer.split(',').map(Number) : []
}
