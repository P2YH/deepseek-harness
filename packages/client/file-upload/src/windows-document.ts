/** Windows desktop confirmation for one original upload name. */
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
 Title="小铀助手 · 文档密级确认" Width="480" SizeToContent="Height" ResizeMode="NoResize"
 WindowStartupLocation="CenterScreen" Background="White" FontFamily="Microsoft YaHei UI" FontSize="14" Topmost="True">
 <StackPanel Margin="26,22">
  <TextBlock Name="Destination" Foreground="#555E68" FontSize="13"/>
  <TextBlock Name="File" Margin="0,6,0,8" FontSize="16" FontWeight="SemiBold" TextWrapping="Wrap"/>
  <TextBlock Foreground="#385950" TextWrapping="Wrap">仅检查文件名，请按文档实际密级确认。</TextBlock>
  <Separator Margin="0,18"/>
  <TextBlock FontWeight="SemiBold" Margin="0,0,0,10">该文档的保密等级是否为非密？（必选）</TextBlock>
  <RadioButton Name="Yes" Content="是，我已核实该文档为非密" Padding="6,0" Margin="0,7"/>
  <RadioButton Name="No" Content="否，该文档不是非密文档" Padding="6,0" Margin="0,7"/>
  <RadioButton Name="Unsure" Content="不确定，需要核实" Padding="6,0" Margin="0,7"/>
  <StackPanel Orientation="Horizontal" HorizontalAlignment="Right" Margin="0,20,0,0">
   <Button IsCancel="True" Width="82" Height="34" Background="White" BorderBrush="#B4B9BD">取消</Button>
   <Button Name="Submit" IsEnabled="False" Width="104" Margin="10,0,0,0" Height="34" Background="#00695C" Foreground="White" BorderThickness="0">确认上传</Button>
  </StackPanel>
 </StackPanel>
</Window>
'@)
$window.FindName('File').Text = $info.name
$window.FindName('Destination').Text = $info.destination
$yes = $window.FindName('Yes')
$submit = $window.FindName('Submit')
$yes.Add_Checked({ $submit.IsEnabled = $true })
$yes.Add_Unchecked({ $submit.IsEnabled = $false })
$submit.Add_Click({ if ($yes.IsChecked) { $window.DialogResult = $true } })
$accepted = $window.ShowDialog()
if ($accepted -and $yes.IsChecked) { [Console]::Write('yes') }
elseif ($window.FindName('No').IsChecked) { [Console]::Write('no') }
elseif ($window.FindName('Unsure').IsChecked) { [Console]::Write('unknown') }
else { [Console]::Write('cancel') }
`

/**
 * @param name - Display-only file name.
 * @param destination - Application operation being approved.
 * @param signal - Calling upload's cancellation.
 * @returns A new decision for this request only.
 */
export async function confirmDocument(name: string, destination: string, signal?: AbortSignal): Promise<'yes' | 'no' | 'unknown' | 'cancel'> {
  const answer = await windows(dialog, Buffer.from(JSON.stringify({ name, destination })), 180_000, signal)
  return answer === 'yes' || answer === 'no' || answer === 'unknown' ? answer : 'cancel'
}
