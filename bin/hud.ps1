param(
  [string]$ToggleFile = "",
  [string]$PosFile = "",
  [switch]$Stop
)

$ErrorActionPreference = "SilentlyContinue"

if (-not $ToggleFile) {
  $baseCache = if ($env:XDG_CACHE_HOME) { $env:XDG_CACHE_HOME } elseif ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME ".cache" }
  $ToggleFile = Join-Path (Join-Path $baseCache "ai-delegator") "toggle.json"
}
$stateDir = Split-Path -Parent $ToggleFile
if (-not $PosFile) {
  $PosFile = Join-Path $stateDir "hud-pos.json"
}
$pidFile = Join-Path $stateDir "hud.pid"

if ($Stop) {
  if (Test-Path $pidFile) {
    $oldPid = (Get-Content $pidFile -Raw).Trim()
    if ($oldPid -match '^\d+$') {
      Stop-Process -Id ([int]$oldPid) -Force -ErrorAction SilentlyContinue
    }
    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  }
  exit 0
}

# Single-instance mutex so running `ai-delegator hud` twice never spawns duplicates
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\AiDelegatorHudPillV1", [ref]$createdNew)
if (-not $createdNew) {
  exit 0
}

try {
  New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
  Set-Content -Path $pidFile -Value $PID -Encoding ASCII

  Add-Type -AssemblyName PresentationFramework
  Add-Type -AssemblyName PresentationCore
  Add-Type -AssemblyName WindowsBase

  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class AiDelWin32 {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool IsIconic(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  public static string GetTitle(IntPtr hWnd) {
    var sb = new StringBuilder(256);
    GetWindowText(hWnd, sb, sb.Capacity);
    return sb.ToString();
  }
}
"@

  # Supported AI / IDE / CLI desktop apps for smart docking & auto-hide
  $TARGET_PROC_RE  = '^(?:antigravity|codex|chatgpt|cursor|claude|code|code - insiders|windsurf|windowsterminal|wt|opencode)$'
  $TARGET_TITLE_RE = '(?:Antigravity|Codex|Cursor|Claude|Windsurf|OpenCode)'

  function Read-ToggleState {
    if ($env:AI_DELEGATOR_ENABLED) {
      $norm = $env:AI_DELEGATOR_ENABLED.Trim().ToLower()
      if ($norm -in @("0","false","off","no","disabled","paused")) { return $false }
      if ($norm -in @("1","true","on","yes","enabled","active")) { return $true }
    }
    try {
      if (Test-Path $ToggleFile) {
        $raw = (Get-Content $ToggleFile -Raw -Encoding UTF8).TrimStart([char]0xFEFF).Trim()
        if ($raw) {
          $obj = $raw | ConvertFrom-Json
          if ($null -ne $obj -and $null -ne $obj.enabled) {
            return [bool]$obj.enabled
          }
        }
      }
    } catch {}
    return $true
  }

  function Write-ToggleState([bool]$nextEnabled) {
    New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
    $payload = @{
      enabled   = $nextEnabled
      updatedAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
      reason    = if ($nextEnabled) { $null } else { "Paused via HUD pill" }
    } | ConvertTo-Json -Depth 3
    $tmp = "$ToggleFile.$PID.tmp"
    [System.IO.File]::WriteAllText($tmp, "$payload`n", (New-Object System.Text.UTF8Encoding($false)))
    try {
      Move-Item -Path $tmp -Destination $ToggleFile -Force
    } catch {
      [System.IO.File]::WriteAllText($ToggleFile, "$payload`n", (New-Object System.Text.UTF8Encoding($false)))
      Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    }
  }

  function Load-HudConfig {
    $cfg = @{
      autoHide = $true
      apps     = @{}
      fallback = $null
    }
    try {
      if (Test-Path $PosFile) {
        $raw = (Get-Content $PosFile -Raw -Encoding UTF8).Trim()
        if ($raw) {
          $parsed = $raw | ConvertFrom-Json
          if ($null -ne $parsed.autoHide) { $cfg.autoHide = [bool]$parsed.autoHide }
          if ($null -ne $parsed.fallback) {
            $cfg.fallback = @{ left = [double]$parsed.fallback.left; top = [double]$parsed.fallback.top }
          }
          if ($null -ne $parsed.apps) {
            foreach ($prop in $parsed.apps.PSObject.Properties) {
              $v = $prop.Value
              if ($null -ne $v.dxRight -and $null -ne $v.dyBottom) {
                $cfg.apps[$prop.Name] = @{ dxRight = [double]$v.dxRight; dyBottom = [double]$v.dyBottom }
              }
            }
          }
        }
      }
    } catch {}
    return $cfg
  }

  function Save-HudConfig($cfg) {
    try {
      $json = $cfg | ConvertTo-Json -Depth 5
      [System.IO.File]::WriteAllText($PosFile, "$json`n", (New-Object System.Text.UTF8Encoding($false)))
    } catch {}
  }

  function Get-DpiScale($window) {
    try {
      $src = [System.Windows.PresentationSource]::FromVisual($window)
      if ($null -ne $src -and $null -ne $src.CompositionTarget) {
        $m = $src.CompositionTarget.TransformFromDevice
        return @{ sx = [double]$m.M11; sy = [double]$m.M22 }
      }
    } catch {}
    return @{ sx = 1.0; sy = 1.0 }
  }

  function Resolve-WindowApp([IntPtr]$hwnd) {
    if ($hwnd -eq [IntPtr]::Zero) { return $null }
    [uint32]$procId = 0
    [void][AiDelWin32]::GetWindowThreadProcessId($hwnd, [ref]$procId)
    if ($procId -eq 0) { return $null }
    $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
    if ($null -eq $proc) { return $null }
    $pname = $proc.ProcessName.ToLower()
    $title = [AiDelWin32]::GetTitle($hwnd)

    $isMatch = ($pname -match $TARGET_PROC_RE) -or ($title -match $TARGET_TITLE_RE)
    if (-not $isMatch) { return $null }

    # Normalize logical app key for separate per-app dock offsets
    $appKey = if ($pname -match 'antigravity' -or $title -match 'Antigravity') { "antigravity" }
              elseif ($pname -match 'codex|chatgpt' -or $title -match 'Codex') { "codex" }
              elseif ($pname -match 'cursor' -or $title -match 'Cursor') { "cursor" }
              elseif ($pname -match 'claude' -or $title -match 'Claude') { "claude" }
              elseif ($pname -match 'windsurf' -or $title -match 'Windsurf') { "windsurf" }
              else { $pname }

    $rect = New-Object AiDelWin32+RECT
    if (-not [AiDelWin32]::GetWindowRect($hwnd, [ref]$rect)) { return $null }
    if (($rect.Right - $rect.Left) -lt 320 -or ($rect.Bottom - $rect.Top) -lt 240) { return $null }

    return @{
      hwnd   = $hwnd
      appKey = $appKey
      rect   = $rect
    }
  }

  # Default per-app dock offsets (dxRight = distance from window right edge to HUD right edge,
  # dyBottom = distance from window bottom edge to HUD bottom edge, in WPF DIP)
  function Get-DefaultDock($appKey) {
    switch ($appKey) {
      "antigravity" { return @{ dxRight = 24.0; dyBottom = 165.0 } } # Right empty area below Overview / Artifacts
      "codex"       { return @{ dxRight = 28.0; dyBottom = 115.0 } } # Right dark panel of Codex
      "cursor"      { return @{ dxRight = 24.0; dyBottom = 110.0 } }
      default       { return @{ dxRight = 24.0; dyBottom = 110.0 } }
    }
  }

  [xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="AI-Delegator HUD"
        Width="212" Height="42"
        WindowStyle="None"
        AllowsTransparency="True"
        Background="Transparent"
        Topmost="True"
        ShowInTaskbar="False"
        ResizeMode="NoResize"
        UseLayoutRounding="True">
  <Border x:Name="PillBorder"
          CornerRadius="12"
          Background="#F014161F"
          BorderBrush="#5522C55E"
          BorderThickness="1.3"
          Padding="12,0,10,0"
          Cursor="Hand">
    <Border.Effect>
      <DropShadowEffect BlurRadius="14" ShadowDepth="2" Opacity="0.52" Color="#000000"/>
    </Border.Effect>
    <Grid>
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="Auto"/>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="Auto"/>
        <ColumnDefinition Width="Auto"/>
      </Grid.ColumnDefinitions>

      <Ellipse x:Name="StatusDot"
               Grid.Column="0"
               Width="9" Height="9"
               Fill="#22C55E"
               VerticalAlignment="Center"
               Margin="0,0,9,0"/>

      <StackPanel Grid.Column="1" VerticalAlignment="Center">
        <TextBlock x:Name="BrandText"
                   Text="AI-Delegator"
                   Foreground="#E2E8F0"
                   FontFamily="Segoe UI"
                   FontSize="12"
                   FontWeight="SemiBold"/>
        <TextBlock x:Name="SubText"
                   Text="Active"
                   Foreground="#64748B"
                   FontFamily="Segoe UI"
                   FontSize="9.5"/>
      </StackPanel>

      <Border x:Name="StateBadge"
              Grid.Column="2"
              CornerRadius="8"
              Background="#2422C55E"
              Padding="8,3,8,3"
              VerticalAlignment="Center"
              Margin="6,0,6,0">
        <TextBlock x:Name="StateText"
                   Text="ON"
                   Foreground="#4ADE80"
                   FontFamily="Consolas"
                   FontSize="11"
                   FontWeight="Bold"/>
      </Border>

      <TextBlock x:Name="CloseBtn"
                 Grid.Column="3"
                 Text="&#215;"
                 Foreground="#64748B"
                 FontFamily="Segoe UI"
                 FontSize="14"
                 FontWeight="Bold"
                 VerticalAlignment="Center"
                 Padding="3,0,1,1"
                 ToolTip="Close HUD (run 'ai-delegator hud' to reopen)"/>
    </Grid>
  </Border>
</Window>
"@

  $reader = New-Object System.Xml.XmlNodeReader $xaml
  $win = [Windows.Markup.XamlReader]::Load($reader)

  $pillBorder = $win.FindName("PillBorder")
  $statusDot  = $win.FindName("StatusDot")
  $subText    = $win.FindName("SubText")
  $stateBadge = $win.FindName("StateBadge")
  $stateText  = $win.FindName("StateText")
  $closeBtn   = $win.FindName("CloseBtn")

  $bc = New-Object System.Windows.Media.BrushConverter
  $script:hudCfg = Load-HudConfig
  $script:isEnabled = Read-ToggleState
  $script:myHwnd = [IntPtr]::Zero
  $script:activeTarget = $null
  $script:isUserDragging = $false

  function Update-Visuals([bool]$on) {
    $script:isEnabled = $on
    $appLabel = if ($null -ne $script:activeTarget) { $script:activeTarget.appKey } else { "all CLIs" }
    if ($on) {
      $pillBorder.BorderBrush = $bc.ConvertFromString("#6622C55E")
      $statusDot.Fill         = $bc.ConvertFromString("#22C55E")
      $stateBadge.Background  = $bc.ConvertFromString("#2622C55E")
      $stateText.Foreground   = $bc.ConvertFromString("#4ADE80")
      $stateText.Text         = "ON"
      $subText.Text           = "Docked: $appLabel"
      $pillBorder.ToolTip     = "AI-Delegator: ON (click to pause across Antigravity, Codex, Cursor, Claude; drag to position for $appLabel)"
    } else {
      $pillBorder.BorderBrush = $bc.ConvertFromString("#66EF4444")
      $statusDot.Fill         = $bc.ConvertFromString("#EF4444")
      $stateBadge.Background  = $bc.ConvertFromString("#26EF4444")
      $stateText.Foreground   = $bc.ConvertFromString("#F87171")
      $stateText.Text         = "OFF"
      $subText.Text           = "Paused ($appLabel)"
      $pillBorder.ToolTip     = "AI-Delegator: OFF / PAUSED (click to resume across all IDEs & CLIs; drag to move)"
    }
  }

  function Position-ForTarget($target) {
    if ($null -eq $target) { return }
    $dpi = Get-DpiScale $win
    $r = $target.rect
    $winLeft   = $r.Left   * $dpi.sx
    $winTop    = $r.Top    * $dpi.sy
    $winRight  = $r.Right  * $dpi.sx
    $winBottom = $r.Bottom * $dpi.sy

    $dock = if ($script:hudCfg.apps.ContainsKey($target.appKey)) {
      $script:hudCfg.apps[$target.appKey]
    } else {
      Get-DefaultDock $target.appKey
    }

    $nextLeft = $winRight - $win.Width - $dock.dxRight
    $nextTop  = $winBottom - $win.Height - $dock.dyBottom

    # Clamp neatly inside target window bounds
    $minLeft = $winLeft + 8
    $maxLeft = [math]::Max($minLeft, $winRight - $win.Width - 8)
    $minTop  = $winTop + 36
    $maxTop  = [math]::Max($minTop, $winBottom - $win.Height - 8)

    $win.Left = [math]::Round([math]::Min($maxLeft, [math]::Max($minLeft, $nextLeft)))
    $win.Top  = [math]::Round([math]::Min($maxTop,  [math]::Max($minTop,  $nextTop)))
  }

  function Save-CurrentDockOffset {
    if ($null -ne $script:activeTarget) {
      $dpi = Get-DpiScale $win
      $rect = New-Object AiDelWin32+RECT
      if ([AiDelWin32]::GetWindowRect($script:activeTarget.hwnd, [ref]$rect)) {
        $winRight  = $rect.Right  * $dpi.sx
        $winBottom = $rect.Bottom * $dpi.sy
        $script:hudCfg.apps[$script:activeTarget.appKey] = @{
          dxRight  = [math]::Round($winRight - $win.Width - $win.Left)
          dyBottom = [math]::Round($winBottom - $win.Height - $win.Top)
        }
      }
    } else {
      $script:hudCfg.fallback = @{ left = [math]::Round($win.Left); top = [math]::Round($win.Top) }
    }
    Save-HudConfig $script:hudCfg
  }

  # Initial placement on primary screen before first foreground tick
  $wa = [System.Windows.SystemParameters]::WorkArea
  if ($null -ne $script:hudCfg.fallback) {
    $win.Left = $script:hudCfg.fallback.left
    $win.Top  = $script:hudCfg.fallback.top
  } else {
    $win.Left = [math]::Round($wa.Right - $win.Width - 28)
    $win.Top  = [math]::Round($wa.Bottom - $win.Height - 165)
  }

  # Right-click context menu
  $ctxMenu = New-Object System.Windows.Controls.ContextMenu

  $miToggle = New-Object System.Windows.Controls.MenuItem
  $miToggle.Header = "Toggle ON / OFF"
  $miToggle.Add_Click({
    $next = -not $script:isEnabled
    Write-ToggleState $next
    Update-Visuals $next
  })

  $miAutoHide = New-Object System.Windows.Controls.MenuItem
  $miAutoHide.Header = "Auto-hide outside IDE / Codex"
  $miAutoHide.IsCheckable = $true
  $miAutoHide.IsChecked = [bool]$script:hudCfg.autoHide
  $miAutoHide.Add_Click({
    $script:hudCfg.autoHide = [bool]$miAutoHide.IsChecked
    Save-HudConfig $script:hudCfg
    if (-not $script:hudCfg.autoHide) {
      $win.Visibility = [System.Windows.Visibility]::Visible
    }
  })

  $miSnapRight = New-Object System.Windows.Controls.MenuItem
  $miSnapRight.Header = "Snap: Right Panel (default)"
  $miSnapRight.Add_Click({
    if ($null -ne $script:activeTarget) {
      $script:hudCfg.apps[$script:activeTarget.appKey] = Get-DefaultDock $script:activeTarget.appKey
      Save-HudConfig $script:hudCfg
      Position-ForTarget $script:activeTarget
    }
  })

  $miSnapChat = New-Object System.Windows.Controls.MenuItem
  $miSnapChat.Header = "Snap: Above Chat (Bottom-Center)"
  $miSnapChat.Add_Click({
    if ($null -ne $script:activeTarget) {
      $dpi = Get-DpiScale $win
      $r = $script:activeTarget.rect
      $w = ($r.Right - $r.Left) * $dpi.sx
      $script:hudCfg.apps[$script:activeTarget.appKey] = @{
        dxRight  = [math]::Round(($w - $win.Width) / 2)
        dyBottom = 115.0
      }
      Save-HudConfig $script:hudCfg
      Position-ForTarget $script:activeTarget
    }
  })

  $miClose = New-Object System.Windows.Controls.MenuItem
  $miClose.Header = "Close HUD"
  $miClose.Add_Click({ $win.Close() })

  [void]$ctxMenu.Items.Add($miToggle)
  [void]$ctxMenu.Items.Add($miAutoHide)
  [void]$ctxMenu.Items.Add((New-Object System.Windows.Controls.Separator))
  [void]$ctxMenu.Items.Add($miSnapRight)
  [void]$ctxMenu.Items.Add($miSnapChat)
  [void]$ctxMenu.Items.Add((New-Object System.Windows.Controls.Separator))
  [void]$ctxMenu.Items.Add($miClose)
  $pillBorder.ContextMenu = $ctxMenu

  # Hover feedback on close button
  $closeBtn.Add_MouseEnter({ $closeBtn.Foreground = $bc.ConvertFromString("#F8FAFC") })
  $closeBtn.Add_MouseLeave({ $closeBtn.Foreground = $bc.ConvertFromString("#64748B") })
  $closeBtn.Add_MouseLeftButtonDown({
    param($s, $e)
    $e.Handled = $true
    $win.Close()
  })

  # Smart click vs drag: drag repositions and saves per-app dock offset; click toggles ON/OFF
  $script:downScreenPt = $null
  $script:downWinLeft  = 0.0
  $script:downWinTop   = 0.0

  $pillBorder.Add_MouseLeftButtonDown({
    param($s, $e)
    if ($e.Source -eq $closeBtn) { return }
    $script:downScreenPt   = $win.PointToScreen($e.GetPosition($win))
    $script:downWinLeft    = $win.Left
    $script:downWinTop     = $win.Top
    $script:isUserDragging = $false
    [void]$pillBorder.CaptureMouse()
  })

  $pillBorder.Add_MouseMove({
    param($s, $e)
    if (-not $pillBorder.IsMouseCaptured -or $null -eq $script:downScreenPt) { return }
    $cur = $win.PointToScreen($e.GetPosition($win))
    $dx = $cur.X - $script:downScreenPt.X
    $dy = $cur.Y - $script:downScreenPt.Y
    if (-not $script:isUserDragging -and ([math]::Abs($dx) -gt 4 -or [math]::Abs($dy) -gt 4)) {
      $script:isUserDragging = $true
    }
    if ($script:isUserDragging) {
      $dpi = Get-DpiScale $win
      $win.Left = $script:downWinLeft + ($dx * $dpi.sx)
      $win.Top  = $script:downWinTop  + ($dy * $dpi.sy)
    }
  })

  $pillBorder.Add_MouseLeftButtonUp({
    param($s, $e)
    if (-not $pillBorder.IsMouseCaptured) { return }
    $pillBorder.ReleaseMouseCapture()
    if ($script:isUserDragging) {
      Save-CurrentDockOffset
    } else {
      $next = -not $script:isEnabled
      Write-ToggleState $next
      Update-Visuals $next
    }
    $script:isUserDragging = $false
    $script:downScreenPt   = $null
  })

  $win.Add_SourceInitialized({
    $helper = New-Object System.Windows.Interop.WindowInteropHelper($win)
    $script:myHwnd = $helper.Handle
  })

  # Fast 250ms tick: tracks foreground IDE/Codex window + syncs toggle.json live
  $script:tickCount = 0
  $timer = New-Object System.Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromMilliseconds(250)
  $timer.Add_Tick({
    $script:tickCount++

    # 1. Sync toggle.json every 1s
    if (($script:tickCount % 4) -eq 0) {
      $live = Read-ToggleState
      if ($live -ne $script:isEnabled) {
        Update-Visuals $live
      }
    }

    if ($script:isUserDragging) { return }

    # 2. Smart window docking + auto-hide
    $fg = [AiDelWin32]::GetForegroundWindow()
    if ($fg -eq $script:myHwnd -and $script:myHwnd -ne [IntPtr]::Zero) {
      # Keep showing while user clicks/interacts with the pill itself
      return
    }

    $target = Resolve-WindowApp $fg
    if ($null -ne $target) {
      $appChanged = ($null -eq $script:activeTarget) -or ($script:activeTarget.appKey -ne $target.appKey)
      $script:activeTarget = $target
      Position-ForTarget $target
      if ($appChanged) {
        Update-Visuals $script:isEnabled
      }
      if ($win.Visibility -ne [System.Windows.Visibility]::Visible) {
        $win.Visibility = [System.Windows.Visibility]::Visible
      }
    } else {
      if ($script:hudCfg.autoHide) {
        if ($win.Visibility -eq [System.Windows.Visibility]::Visible) {
          $win.Visibility = [System.Windows.Visibility]::Hidden
        }
      } else {
        if ($win.Visibility -ne [System.Windows.Visibility]::Visible) {
          $win.Visibility = [System.Windows.Visibility]::Visible
        }
      }
    }
  })
  $timer.Start()

  $win.Add_Closed({
    $timer.Stop()
    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  })

  Update-Visuals $script:isEnabled
  [void]$win.ShowDialog()
} finally {
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  if ($mutex) {
    try { $mutex.ReleaseMutex() } catch {}
    $mutex.Dispose()
  }
}
