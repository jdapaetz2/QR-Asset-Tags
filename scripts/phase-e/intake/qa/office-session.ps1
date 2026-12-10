# Engineering Phase E5B QA guard: the kit's Office checks use only a copy of Word or Excel they start themselves, and
# never the one a person is using. Dot-source it from a QA script:
#
#   . (Join-Path $PSScriptRoot 'office-session.ps1')
#   $session = Start-QaOffice -App Word      # or Excel
#   $word = $session.App
#   try { ... open COPIES of the files, read-only where possible, close each one you opened ... }
#   finally { Stop-QaOffice $session }
#
# What it guarantees:
#  - It notes the Word or Excel processes already running before it starts one, and goes on only if a NEW process
#    appeared that is hidden and has nothing open. Otherwise (Office handed back a copy someone is using) it lets go of
#    it untouched, before changing anything, and stops with a message: close that Office app or skip the check.
#  - Its settings (hidden, no alerts, macros never run) last only for its own session. It never writes Office options or
#    the Normal template: changes to Normal are discarded when it quits.
#  - It quits only its own copy, and only when nothing else is open in it: if someone opened a file in that copy while
#    the check ran, it shows the window and leaves it to them instead of closing their file.
#  - It never ends any other Word or Excel process.

function Get-QaOfficeIds([string]$ProcessName) {
  return @(Get-Process -Name $ProcessName -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
}

function Start-QaOffice {
  param([Parameter(Mandatory = $true)][ValidateSet('Word', 'Excel')][string]$App)
  $processName = if ($App -eq 'Word') { 'WINWORD' } else { 'EXCEL' }
  $before = Get-QaOfficeIds $processName
  if ($before.Count) { Write-Host "== $App already running (process $($before -join ', ')): it is left alone; this check starts its own copy." }
  $com = New-Object -ComObject "$App.Application"
  $mine = @()
  for ($i = 0; $i -lt 20 -and $mine.Count -eq 0; $i++) {
    $mine = @(Get-QaOfficeIds $processName | Where-Object { $before -notcontains $_ })
    if ($mine.Count -eq 0) { Start-Sleep -Milliseconds 250 }
  }
  # Read-only checks first: a copy someone is using is visible or has files open; ours is neither.
  $open = if ($App -eq 'Word') { $com.Documents.Count } else { $com.Workbooks.Count }
  if ($mine.Count -ne 1 -or $com.Visible -or $open -gt 0) {
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($com)
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
    throw "$App did not start a separate copy for this check (it may have handed back the one in use). Nothing in it was changed. Close $App and run the check again, or skip it."
  }
  if ($App -eq 'Word') { $com.DisplayAlerts = 0 } else { $com.DisplayAlerts = $false }   # this session only
  $com.Visible = $false
  $com.AutomationSecurity = 3   # msoAutomationSecurityForceDisable: never run macros (this session only)
  return [pscustomobject]@{ Name = $App; App = $com; ProcessId = $mine[0] }
}

function Stop-QaOffice {
  param([Parameter(Mandatory = $true)]$Session)
  $app = $Session.App
  $empty = $false
  try {
    $open = if ($Session.Name -eq 'Word') { $app.Documents.Count } else { $app.Workbooks.Count }
    if ($open -gt 0) {
      # A file the check didn't open is in this copy (someone opened it while the check ran): never close it.
      $app.Visible = $true
      Write-Warning "$($Session.Name) (process $($Session.ProcessId)) has $open file(s) the check didn't open; it was left open and shown, not closed."
    } else {
      $empty = $true
      # Nothing is open in it, so Quit has nothing to save. (Word's Quit takes its arguments by reference; called with
      # none it never prompts once its documents are closed and Normal is marked saved.)
      if ($Session.Name -eq 'Word') { try { $app.NormalTemplate.Saved = $true } catch { } }   # Normal is never saved
      try { $app.Quit() } catch { Write-Warning "$($Session.Name) did not quit by itself ($($_.Exception.Message))." }
    }
  } catch {
    Write-Warning "Could not read $($Session.Name)'s open files ($($_.Exception.Message)); its copy was left running."
  } finally {
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app)
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
  }
  if (-not $empty) { return }
  # Only its own copy, and only once it was seen with nothing open.
  $p = Get-Process -Id $Session.ProcessId -ErrorAction SilentlyContinue
  if ($p -and -not $p.WaitForExit(15000)) {
    Stop-Process -Id $Session.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Host "== ended this check's own $($Session.Name) copy (process $($Session.ProcessId)), which did not exit after Quit."
  }
}
