'use strict';
// Windows toast through PowerShell and the built-in WinRT API (no modules to install).
// The script below is a constant: all message text travels in environment variables,
// so nothing from a test run is ever parsed as PowerShell. Single quotes only, so
// Windows argument quoting cannot alter it.
const { spawnSync } = require('child_process');

// The AppUserModelID Windows already has for PowerShell; toasts need a registered one.
const APP_ID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';

const SCRIPT = [
  `$ErrorActionPreference = 'Stop'`,
  `[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]`,
  `[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]`,
  `function esc($s) { [System.Security.SecurityElement]::Escape([string]$s) }`,
  `$launch = esc $env:AGX_TOAST_LAUNCH`,
  `$xml = '<toast activationType=''protocol'' launch=''' + $launch + '''><visual><binding template=''ToastGeneric''>'`,
  `$xml += '<text>' + (esc $env:AGX_TOAST_TITLE) + '</text><text>' + (esc $env:AGX_TOAST_LINE1) + '</text><text>' + (esc $env:AGX_TOAST_LINE2) + '</text>'`,
  `$xml += '</binding></visual><actions><action content=''' + (esc $env:AGX_TOAST_BUTTON) + ''' activationType=''protocol'' arguments=''' + $launch + '''/></actions></toast>'`,
  `$doc = New-Object Windows.Data.Xml.Dom.XmlDocument`,
  `$doc.LoadXml($xml)`,
  `$toast = New-Object Windows.UI.Notifications.ToastNotification $doc`,
  `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($env:AGX_TOAST_APP).Show($toast)`,
].join('\n');

// message: {title, body:[line1, line2], button}; launch: the file:/// URL of the report.
function showToast(message, launch, { platform = process.platform, spawn = spawnSync } = {}) {
  if (platform !== 'win32') return { result: 'SKIPPED', reason: `desktop notifications are Windows-only in this version (this is ${platform})` };
  const r = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], {
    env: {
      ...process.env,
      AGX_TOAST_APP: APP_ID,
      AGX_TOAST_TITLE: message.title,
      AGX_TOAST_LINE1: message.body[0] || '',
      AGX_TOAST_LINE2: message.body[1] || '',
      AGX_TOAST_BUTTON: message.button,
      AGX_TOAST_LAUNCH: launch,
    },
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  if (r.error) return { result: 'FAIL', reason: `could not run powershell.exe: ${r.error.code || r.error.message}` };
  if (r.status !== 0) {
    const detail = String(r.stderr || '').split(/\r?\n/).find(l => l.trim()) || `exit ${r.status}`;
    return { result: 'FAIL', reason: `Windows refused the notification: ${detail.trim().slice(0, 300)}` };
  }
  return { result: 'OK' };
}

module.exports = { showToast, SCRIPT, APP_ID };
