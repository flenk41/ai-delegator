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

# Single-instance mutex so multiple IDEs (Codex + Antigravity + Cursor) share one HUD
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\AiDelegatorHudPillV2", [ref]$createdNew)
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

public static class AiDelWin32V2 {
  public const int GWL_EXSTYLE       = -20;
  public const int WS_EX_TOOLWINDOW  = 0x00000080;
  public const int WS_EX_NOACTIVATE  = 0x08000000;
  public const uint GA_ROOTOWNER     = 3;
  public const int WM_MOUSEACTIVATE  = 0x0021;
  public const int MA_NOACTIVATE     = 3;
  public const int SW_HIDE           = 0;
  public const int SW_SHOWNOACTIVATE = 4;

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
  public static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);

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
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr")]
  private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);

  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr")]
  private static extern IntPtr SetWindowLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

  [DllImport("user32.dll", EntryPoint = "GetWindowLong")]
  private static extern int GetWindowLong32(IntPtr hWnd, int nIndex);

  [DllImport("user32.dll", EntryPoint = "SetWindowLong")]
  private static extern int SetWindowLong32(IntPtr hWnd, int nIndex, int dwNewLong);

  public static void MakeNoActivateToolWindow(IntPtr hWnd) {
    if (IntPtr.Size == 8) {
      long cur = GetWindowLongPtr64(hWnd, GWL_EXSTYLE).ToInt64();
      long next = cur | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
      SetWindowLongPtr64(hWnd, GWL_EXSTYLE, new IntPtr(next));
    } else {
      int cur = GetWindowLong32(hWnd, GWL_EXSTYLE);
      int next = cur | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
      SetWindowLong32(hWnd, GWL_EXSTYLE, next);
    }
  }

  public static string GetTitle(IntPtr hWnd) {
    var sb = new StringBuilder(256);
    GetWindowText(hWnd, sb, sb.Capacity);
    return sb.ToString();
  }
}
"@

  # Supported AI apps, IDEs, and CLI terminals (never leaks onto browsers, games, Discord, Telegram, Desktop)
  $TARGET_PROC_RE  = '^(?:antigravity|codex|chatgpt|cursor|claude|code|code - insiders|windsurf|opencode|windowsterminal|wt|powershell|pwsh|cmd|mintty|wezterm-gui|alacritty|kitty|tabby|hyper)$'
  $TARGET_TITLE_RE = '(?:Antigravity|Codex|Cursor|Claude|Windsurf|OpenCode|Gemini CLI|PowerShell|Command Prompt)'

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
      reason    = if ($nextEnabled) { $null } else { "Paused via HUD" }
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
    $cfg = @{ apps = @{} }
    try {
      if (Test-Path $PosFile) {
        $raw = (Get-Content $PosFile -Raw -Encoding UTF8).Trim()
        if ($raw) {
          $parsed = $raw | ConvertFrom-Json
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

  $script:procCache = @{}

  function Resolve-WindowApp([IntPtr]$hwnd) {
    if ($hwnd -eq [IntPtr]::Zero) { return $null }
    $root = [AiDelWin32V2]::GetAncestor($hwnd, [AiDelWin32V2]::GA_ROOTOWNER)
    if ($root -ne [IntPtr]::Zero) { $hwnd = $root }

    if (-not [AiDelWin32V2]::IsWindowVisible($hwnd)) { return $null }
    if ([AiDelWin32V2]::IsIconic($hwnd)) { return $null }

    [uint32]$procId = 0
    [void][AiDelWin32V2]::GetWindowThreadProcessId($hwnd, [ref]$procId)
    if ($procId -eq 0 -or $procId -eq $PID) { return $null }

    $cached = $script:procCache[$procId]
    if ($null -eq $cached) {
      $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
      if ($null -eq $proc) { return $null }
      $pname = $proc.ProcessName.ToLower()
      $title = [AiDelWin32V2]::GetTitle($hwnd)
      $isMatch = ($pname -match $TARGET_PROC_RE) -or ($title -match $TARGET_TITLE_RE)
      $appKey = if (-not $isMatch) { "" }
                elseif ($pname -match 'antigravity' -or $title -match 'Antigravity') { "antigravity" }
                elseif ($pname -match 'codex|chatgpt' -or $title -match 'Codex') { "codex" }
                elseif ($pname -match 'cursor' -or $title -match 'Cursor') { "cursor" }
                elseif ($pname -match 'claude' -or $title -match 'Claude') { "claude" }
                elseif ($pname -match 'windsurf' -or $title -match 'Windsurf') { "windsurf" }
                elseif ($pname -match 'windowsterminal|wt|powershell|pwsh|cmd|mintty|wezterm|alacritty|kitty|tabby|hyper') { "cli" }
                else { $pname }
      $script:procCache[$procId] = $appKey
      $cached = $appKey
    }
    if (-not $cached) { return $null }

    $rect = New-Object AiDelWin32V2+RECT
    if (-not [AiDelWin32V2]::GetWindowRect($hwnd, [ref]$rect)) { return $null }
    if (($rect.Right - $rect.Left) -lt 360 -or ($rect.Bottom - $rect.Top) -lt 240) { return $null }

    return @{
      hwnd   = $hwnd
      appKey = $cached
      rect   = $rect
    }
  }

  function Get-DefaultDock($appKey) {
    switch ($appKey) {
      "antigravity" { return @{ dxRight = 24.0; dyBottom = 170.0 } } # Right empty column below Artifacts
      "codex"       { return @{ dxRight = 28.0; dyBottom = 115.0 } } # Right panel of Codex
      "cursor"      { return @{ dxRight = 24.0; dyBottom = 110.0 } }
      "cli"         { return @{ dxRight = 22.0; dyBottom = 26.0  } } # Bottom-right corner of terminal
      default       { return @{ dxRight = 24.0; dyBottom = 110.0 } }
    }
  }

  [xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="AI-Delegator HUD"
        Width="196" Height="38"
        Left="-9999" Top="-9999"
        WindowStyle="None"
        AllowsTransparency="True"
        Background="Transparent"
        Topmost="True"
        ShowActivated="False"
        ShowInTaskbar="False"
        Focusable="False"
        ResizeMode="NoResize"
        UseLayoutRounding="True">
  <Border x:Name="PillBorder"
          CornerRadius="10"
          Background="#F214151C"
          BorderBrush="#5522C55E"
          BorderThickness="1.2"
          Padding="11,0,10,0"
          Cursor="Hand">
    <Border.Effect>
      <DropShadowEffect BlurRadius="10" ShadowDepth="1" Opacity="0.45" Color="#000000"/>
    </Border.Effect>
    <Grid>
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="Auto"/>
        <ColumnDefinition Width="*"/>
        <ColumnDefinition Width="Auto"/>
      </Grid.ColumnDefinitions>

      <Ellipse x:Name="StatusDot"
               Grid.Column="0"
               Width="8" Height="8"
               Fill="#22C55E"
               VerticalAlignment="Center"
               Margin="0,0,9,0"/>

      <StackPanel Grid.Column="1" VerticalAlignment="Center">
        <TextBlock x:Name="BrandText"
                   Text="AI-Delegator"
                   Foreground="#E2E8F0"
                   FontFamily="Segoe UI"
                   FontSize="11.5"
                   FontWeight="SemiBold"/>
        <TextBlock x:Name="SubText"
                   Text="Active"
                   Foreground="#64748B"
                   FontFamily="Segoe UI"
                   FontSize="9"/>
      </StackPanel>

      <Border x:Name="StateBadge"
              Grid.Column="2"
              CornerRadius="7"
              Background="#2422C55E"
              Padding="8,2.5,8,2.5"
              VerticalAlignment="Center"
              Margin="8,0,0,0">
        <TextBlock x:Name="StateText"
                   Text="ON"
                   Foreground="#4ADE80"
                   FontFamily="Consolas"
                   FontSize="10.5"
                   FontWeight="Bold"/>
      </Border>
    </Grid>
  </Border>
</Window>
"@

  # Non-modal WPF Application with OnExplicitShutdown so hiding/minimizing NEVER exits the HUD!
  $wpfApp = [System.Windows.Application]::Current
  if ($null -eq $wpfApp) {
    $wpfApp = New-Object System.Windows.Application
  }
  $wpfApp.ShutdownMode = [System.Windows.ShutdownMode]::OnExplicitShutdown

  $reader = New-Object System.Xml.XmlNodeReader $xaml
  $win = [Windows.Markup.XamlReader]::Load($reader)

  $pillBorder = $win.FindName("PillBorder")
  $statusDot  = $win.FindName("StatusDot")
  $subText    = $win.FindName("SubText")
  $stateBadge = $win.FindName("StateBadge")
  $stateText  = $win.FindName("StateText")

  $bc = New-Object System.Windows.Media.BrushConverter
  $script:hudCfg = Load-HudConfig
  $script:isEnabled = Read-ToggleState
  $script:myHwnd = [IntPtr]::Zero
  $script:isShown = $false
  $script:activeTarget = $null
  $script:isUserDragging = $false
  $script:lastRectSig = ""

  function Set-HudVisible([bool]$wantVisible) {
    if ($script:myHwnd -eq [IntPtr]::Zero) { return }
    if ($wantVisible -and -not $script:isShown) {
      [void][AiDelWin32V2]::ShowWindow($script:myHwnd, [AiDelWin32V2]::SW_SHOWNOACTIVATE)
      $script:isShown = $true
    } elseif (-not $wantVisible -and $script:isShown) {
      [void][AiDelWin32V2]::ShowWindow($script:myHwnd, [AiDelWin32V2]::SW_HIDE)
      $script:isShown = $false
    }
  }

  function Update-Visuals([bool]$on) {
    $script:isEnabled = $on
    $appLabel = if ($null -ne $script:activeTarget) { $script:activeTarget.appKey } else { "IDE" }
    if ($on) {
      $pillBorder.BorderBrush = $bc.ConvertFromString("#5E22C55E")
      $statusDot.Fill         = $bc.ConvertFromString("#22C55E")
      $stateBadge.Background  = $bc.ConvertFromString("#2422C55E")
      $stateText.Foreground   = $bc.ConvertFromString("#4ADE80")
      $stateText.Text         = "ON"
      $subText.Text           = "Active ($appLabel)"
      $pillBorder.ToolTip     = "AI-Delegator ON - click to pause (drag to position for $appLabel; right-click for menu)"
    } else {
      $pillBorder.BorderBrush = $bc.ConvertFromString("#5EEF4444")
      $statusDot.Fill         = $bc.ConvertFromString("#EF4444")
      $stateBadge.Background  = $bc.ConvertFromString("#24EF4444")
      $stateText.Foreground   = $bc.ConvertFromString("#F87171")
      $stateText.Text         = "OFF"
      $subText.Text           = "Paused ($appLabel)"
      $pillBorder.ToolTip     = "AI-Delegator OFF - click to resume (drag to position for $appLabel; right-click for menu)"
    }
  }

  function Position-ForTarget($target, [bool]$force = $false) {
    if ($null -eq $target) { return }
    $r = $target.rect
    $sig = "$($target.appKey):$($r.Left),$($r.Top),$($r.Right),$($r.Bottom)"
    if (-not $force -and $sig -eq $script:lastRectSig) { return }
    $script:lastRectSig = $sig

    $dpi = Get-DpiScale $win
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

    $minLeft = $winLeft + 8
    $maxLeft = [math]::Max($minLeft, $winRight - $win.Width - 8)
    $minTop  = $winTop + 36
    $maxTop  = [math]::Max($minTop, $winBottom - $win.Height - 8)

    $win.Left = [math]::Round([math]::Min($maxLeft, [math]::Max($minLeft, $nextLeft)))
    $win.Top  = [math]::Round([math]::Min($maxTop,  [math]::Max($minTop,  $nextTop)))
  }

  function Save-CurrentDockOffset {
    if ($null -eq $script:activeTarget) { return }
    $dpi = Get-DpiScale $win
    $rect = New-Object AiDelWin32V2+RECT
    if ([AiDelWin32V2]::GetWindowRect($script:activeTarget.hwnd, [ref]$rect)) {
      $winRight  = $rect.Right  * $dpi.sx
      $winBottom = $rect.Bottom * $dpi.sy
      $script:hudCfg.apps[$script:activeTarget.appKey] = @{
        dxRight  = [math]::Round($winRight - $win.Width - $win.Left)
        dyBottom = [math]::Round($winBottom - $win.Height - $win.Top)
      }
      $script:lastRectSig = ""
      Save-HudConfig $script:hudCfg
    }
  }

  # Right-click context menu (no visible X button on the pill itself)
  $ctxMenu = New-Object System.Windows.Controls.ContextMenu

  $miToggle = New-Object System.Windows.Controls.MenuItem
  $miToggle.Header = "Toggle ON / OFF"
  $miToggle.Add_Click({
    $next = -not $script:isEnabled
    Write-ToggleState $next
    Update-Visuals $next
  })

  $miSnapRight = New-Object System.Windows.Controls.MenuItem
  $miSnapRight.Header = "Snap: Right Panel"
  $miSnapRight.Add_Click({
    if ($null -ne $script:activeTarget) {
      $script:hudCfg.apps[$script:activeTarget.appKey] = Get-DefaultDock $script:activeTarget.appKey
      Save-HudConfig $script:hudCfg
      Position-ForTarget $script:activeTarget $true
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
      Position-ForTarget $script:activeTarget $true
    }
  })

  $miClose = New-Object System.Windows.Controls.MenuItem
  $miClose.Header = "Stop HUD (ai-delegator hud stop)"
  $miClose.Add_Click({
    $timer.Stop()
    $win.Close()
    $wpfApp.Shutdown()
  })

  [void]$ctxMenu.Items.Add($miToggle)
  [void]$ctxMenu.Items.Add((New-Object System.Windows.Controls.Separator))
  [void]$ctxMenu.Items.Add($miSnapRight)
  [void]$ctxMenu.Items.Add($miSnapChat)
  [void]$ctxMenu.Items.Add((New-Object System.Windows.Controls.Separator))
  [void]$ctxMenu.Items.Add($miClose)
  $pillBorder.ContextMenu = $ctxMenu

  # Click toggles ON/OFF without stealing focus & NEVER exits; drag saves per-app dock offset
  $script:downScreenPt = $null
  $script:downWinLeft  = 0.0
  $script:downWinTop   = 0.0

  $pillBorder.Add_MouseLeftButtonDown({
    param($s, $e)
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
    [AiDelWin32V2]::MakeNoActivateToolWindow($script:myHwnd)
    $hwndSrc = [System.Windows.Interop.HwndSource]::FromHwnd($script:myHwnd)
    if ($null -ne $hwndSrc) {
      $hook = [System.Windows.Interop.HwndSourceHook]{
        param([IntPtr]$h, [int]$msg, [IntPtr]$wParam, [IntPtr]$lParam, [ref]$handled)
        if ($msg -eq [AiDelWin32V2]::WM_MOUSEACTIVATE) {
          $handled.Value = $true
          return [IntPtr]([AiDelWin32V2]::MA_NOACTIVATE)
        }
        return [IntPtr]::Zero
      }
      $hwndSrc.AddHook($hook)
    }
  })

  # 50ms tight window glue: hides cleanly on minimize/alt-tab, stays alive forever, never exits on OFF
  $script:tickCount = 0
  $timer = New-Object System.Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromMilliseconds(50)
  $timer.Add_Tick({
    $script:tickCount++

    # Sync toggle.json every 1s & prune process cache every 30s
    if (($script:tickCount % 20) -eq 0) {
      $live = Read-ToggleState
      if ($live -ne $script:isEnabled) {
        Update-Visuals $live
      }
    }
    if (($script:tickCount % 600) -eq 0) {
      $script:procCache.Clear()
    }

    if ($script:isUserDragging) { return }

    $fg = [AiDelWin32V2]::GetForegroundWindow()
    if ($fg -eq $script:myHwnd -and $script:myHwnd -ne [IntPtr]::Zero) {
      return
    }

    $target = Resolve-WindowApp $fg
    if ($null -ne $target) {
      $appChanged = ($null -eq $script:activeTarget) -or ($script:activeTarget.appKey -ne $target.appKey)
      $script:activeTarget = $target
      Position-ForTarget $target $appChanged
      if ($appChanged) {
        Update-Visuals $script:isEnabled
      }
      Set-HudVisible $true
    } else {
      # Hide silently without closing the WPF Application
      Set-HudVisible $false
    }
  })
  $timer.Start()

  Update-Visuals $script:isEnabled
  $win.Show()
  # Immediately hide until first 50ms tick docks to an active AI/CLI window
  $script:isShown = $true
  Set-HudVisible $false
  [void]$wpfApp.Run()
} finally {
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  if ($mutex) {
    try { $mutex.ReleaseMutex() } catch {}
    $mutex.Dispose()
  }
}
