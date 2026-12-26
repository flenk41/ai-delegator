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

  function Save-HudPos([double]$left, [double]$top) {
    try {
      $posJson = (@{ left = [math]::Round($left); top = [math]::Round($top) } | ConvertTo-Json -Compress)
      [System.IO.File]::WriteAllText($PosFile, $posJson, (New-Object System.Text.UTF8Encoding($false)))
    } catch {}
  }

  function Load-HudPos {
    try {
      if (Test-Path $PosFile) {
        $p = (Get-Content $PosFile -Raw -Encoding UTF8) | ConvertFrom-Json
        if ($null -ne $p.left -and $null -ne $p.top) {
          return @{ left = [double]$p.left; top = [double]$p.top }
        }
      }
    } catch {}
    return $null
  }

  [xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="AI-Delegator HUD"
        Width="188" Height="36"
        WindowStyle="None"
        AllowsTransparency="True"
        Background="Transparent"
        Topmost="True"
        ShowInTaskbar="False"
        ResizeMode="NoResize"
        UseLayoutRounding="True">
  <Border x:Name="PillBorder"
          CornerRadius="18"
          Background="#EC12141B"
          BorderBrush="#4022C55E"
          BorderThickness="1.4"
          Padding="12,0,8,0"
          Cursor="Hand">
    <Border.Effect>
      <DropShadowEffect BlurRadius="14" ShadowDepth="2" Opacity="0.55" Color="#000000"/>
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
               Margin="0,0,8,0"/>

      <TextBlock x:Name="BrandText"
                 Grid.Column="1"
                 Text="AI-Delegator"
                 Foreground="#E2E8F0"
                 FontFamily="Segoe UI"
                 FontSize="12"
                 FontWeight="SemiBold"
                 VerticalAlignment="Center"/>

      <Border x:Name="StateBadge"
              Grid.Column="2"
              CornerRadius="9"
              Background="#2422C55E"
              Padding="7,2,7,2"
              VerticalAlignment="Center"
              Margin="6,0,4,0">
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
                 Padding="4,0,2,1"
                 ToolTip="Close floating toggle (ai-delegator hud to reopen)"/>
    </Grid>
  </Border>
</Window>
"@

  $reader = New-Object System.Xml.XmlNodeReader $xaml
  $win = [Windows.Markup.XamlReader]::Load($reader)

  $pillBorder = $win.FindName("PillBorder")
  $statusDot  = $win.FindName("StatusDot")
  $stateBadge = $win.FindName("StateBadge")
  $stateText  = $win.FindName("StateText")
  $closeBtn   = $win.FindName("CloseBtn")

  $bc = New-Object System.Windows.Media.BrushConverter
  $script:isEnabled = Read-ToggleState

  function Update-Visuals([bool]$on) {
    $script:isEnabled = $on
    if ($on) {
      $pillBorder.BorderBrush = $bc.ConvertFromString("#7022C55E")
      $statusDot.Fill         = $bc.ConvertFromString("#22C55E")
      $stateBadge.Background  = $bc.ConvertFromString("#2622C55E")
      $stateText.Foreground   = $bc.ConvertFromString("#4ADE80")
      $stateText.Text         = "ON"
      $pillBorder.ToolTip     = "AI-Delegator: ON (click to pause across Cursor, Codex, Antigravity, Claude; drag to move)"
    } else {
      $pillBorder.BorderBrush = $bc.ConvertFromString("#70EF4444")
      $statusDot.Fill         = $bc.ConvertFromString("#EF4444")
      $stateBadge.Background  = $bc.ConvertFromString("#26EF4444")
      $stateText.Foreground   = $bc.ConvertFromString("#F87171")
      $stateText.Text         = "OFF"
      $pillBorder.ToolTip     = "AI-Delegator: OFF / PAUSED (click to resume across all IDEs & CLIs; drag to move)"
    }
  }

  # Position above bottom-center chat box by default (clamped to primary screen work area)
  $wa = [System.Windows.SystemParameters]::WorkArea
  $savedPos = Load-HudPos
  if ($savedPos -and $savedPos.left -ge ($wa.Left - 40) -and $savedPos.left -le ($wa.Right - 40) -and $savedPos.top -ge ($wa.Top - 10) -and $savedPos.top -le ($wa.Bottom - 20)) {
    $win.Left = $savedPos.left
    $win.Top  = $savedPos.top
  } else {
    $win.Left = [math]::Round($wa.Left + ($wa.Width - $win.Width) / 2)
    $win.Top  = [math]::Round($wa.Bottom - 122)
  }

  # Context menu (right-click)
  $ctxMenu = New-Object System.Windows.Controls.ContextMenu
  $miToggle = New-Object System.Windows.Controls.MenuItem
  $miToggle.Header = "Toggle ON / OFF"
  $miToggle.Add_Click({
    $next = -not $script:isEnabled
    Write-ToggleState $next
    Update-Visuals $next
  })
  $miSnapCenter = New-Object System.Windows.Controls.MenuItem
  $miSnapCenter.Header = "Snap Above Chat (Bottom-Center)"
  $miSnapCenter.Add_Click({
    $curWa = [System.Windows.SystemParameters]::WorkArea
    $win.Left = [math]::Round($curWa.Left + ($curWa.Width - $win.Width) / 2)
    $win.Top  = [math]::Round($curWa.Bottom - 122)
    Save-HudPos $win.Left $win.Top
  })
  $miSnapCorner = New-Object System.Windows.Controls.MenuItem
  $miSnapCorner.Header = "Snap Bottom-Right"
  $miSnapCorner.Add_Click({
    $curWa = [System.Windows.SystemParameters]::WorkArea
    $win.Left = [math]::Round($curWa.Right - $win.Width - 20)
    $win.Top  = [math]::Round($curWa.Bottom - $win.Height - 16)
    Save-HudPos $win.Left $win.Top
  })
  $miClose = New-Object System.Windows.Controls.MenuItem
  $miClose.Header = "Close HUD"
  $miClose.Add_Click({ $win.Close() })

  [void]$ctxMenu.Items.Add($miToggle)
  [void]$ctxMenu.Items.Add((New-Object System.Windows.Controls.Separator))
  [void]$ctxMenu.Items.Add($miSnapCenter)
  [void]$ctxMenu.Items.Add($miSnapCorner)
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

  # Smart click vs drag: drag moves pill & saves position; quick click toggles ON/OFF
  $script:downScreenPt = $null
  $script:downWinLeft  = 0.0
  $script:downWinTop   = 0.0
  $script:dragging     = $false

  $pillBorder.Add_MouseLeftButtonDown({
    param($s, $e)
    if ($e.Source -eq $closeBtn) { return }
    $script:downScreenPt = $win.PointToScreen($e.GetPosition($win))
    $script:downWinLeft  = $win.Left
    $script:downWinTop   = $win.Top
    $script:dragging     = $false
    [void]$pillBorder.CaptureMouse()
  })

  $pillBorder.Add_MouseMove({
    param($s, $e)
    if (-not $pillBorder.IsMouseCaptured -or $null -eq $script:downScreenPt) { return }
    $cur = $win.PointToScreen($e.GetPosition($win))
    $dx = $cur.X - $script:downScreenPt.X
    $dy = $cur.Y - $script:downScreenPt.Y
    if (-not $script:dragging -and ([math]::Abs($dx) -gt 4 -or [math]::Abs($dy) -gt 4)) {
      $script:dragging = $true
    }
    if ($script:dragging) {
      $win.Left = $script:downWinLeft + $dx
      $win.Top  = $script:downWinTop + $dy
    }
  })

  $pillBorder.Add_MouseLeftButtonUp({
    param($s, $e)
    if (-not $pillBorder.IsMouseCaptured) { return }
    $pillBorder.ReleaseMouseCapture()
    if ($script:dragging) {
      Save-HudPos $win.Left $win.Top
    } else {
      $next = -not $script:isEnabled
      Write-ToggleState $next
      Update-Visuals $next
    }
    $script:dragging = $false
    $script:downScreenPt = $null
  })

  # Poll toggle.json every 1s so CLI / MCP App changes reflect live on the pill
  $timer = New-Object System.Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromMilliseconds(1000)
  $timer.Add_Tick({
    $live = Read-ToggleState
    if ($live -ne $script:isEnabled) {
      Update-Visuals $live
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
