param([switch]$SelfTest)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$directory = Join-Path $env:LOCALAPPDATA 'Relay'
if ($SelfTest) { $directory = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()) }
$path = Join-Path $directory 'providers.dat'
function Read-RelaySettings {
    if (!(Test-Path -LiteralPath $path)) { return @{} }
    $bytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($path), $null, 'CurrentUser')
    $settings = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
    $result = @{}
    foreach ($item in $settings.PSObject.Properties) { $result[$item.Name] = $item.Value }
    return $result
}
function Save-RelaySettings($values) {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($values | ConvertTo-Json -Compress))
    $protected = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, 'CurrentUser')
    [void][IO.Directory]::CreateDirectory($directory)
    $temp = Join-Path $directory ([guid]::NewGuid().ToString() + '.tmp')
    try {
        [IO.File]::WriteAllBytes($temp, $protected)
        if ([IO.File]::Exists($path)) { [IO.File]::Replace($temp, $path, [System.Management.Automation.Language.NullString]::Value) }
        else { [IO.File]::Move($temp, $path) }
    } finally {
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}
[Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object Windows.Forms.Form
$form.Text = 'Relay  |  Sign-in settings'
$form.Font = New-Object Drawing.Font('Segoe UI', 10)
$form.ClientSize = New-Object Drawing.Size(630, 626)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.AutoScaleMode = 'Dpi'
$form.AutoScroll = $true
$form.BackColor = [Drawing.Color]::White
$form.ForeColor = [Drawing.Color]::FromArgb(39,39,62)
function Add-RelayControl($type,$text,$x,$y,$width,$height) {
    $control = New-Object ('Windows.Forms.' + $type)
    $control.SetBounds($x,$y,$width,$height)
    $control.Text = $text
    $form.Controls.Add($control)
    return $control
}
$port = if ($env:PORT) { [int]$env:PORT } elseif ($env:RELAY_TLS_PFX) { 4322 } else { 4321 }
$origin = if ($env:RELAY_TLS_PFX) { 'https://localhost:' + $port } else { 'http://127.0.0.1:' + $port }
$origin = ([Uri]$origin).GetLeftPart([UriPartial]::Authority)
$settings = Read-RelaySettings
$fields = @{}
function Add-RelayField($label,$key,$y,$masked) {
    [void](Add-RelayControl Label $label 24 ($y+2) 142 26)
    $field = Add-RelayControl TextBox '' 172 $y 432 28
    $field.AccessibleName = $label
    $field.UseSystemPasswordChar = $masked
    $field.Text = $settings[$key]
    $fields[$key] = $field
}
function Add-RelayGroup($y,$name,$link,$hint,$label,$key,$secretLabel,$secret) {
    $title = Add-RelayControl LinkLabel $name 24 $y 580 26
    $title.Tag = $link
    $title.Add_LinkClicked({ param($sender,$eventArgs) [void][Diagnostics.Process]::Start($sender.Tag) })
    if ($hint.StartsWith('http')) {
        [void](Add-RelayControl Label 'Callback URL' 24 ($y+31) 140 25)
        $url = Add-RelayControl TextBox $hint 172 ($y+28) 432 28
        $url.ReadOnly = $true
        $url.AccessibleName = $name + ' callback URL'
    } else {
        [void](Add-RelayControl Label $hint 24 ($y+29) 590 26)
    }
    Add-RelayField $label $key ($y+63) $false
    Add-RelayField $secretLabel $secret ($y+98) $true
}
[void](Add-RelayControl Label ('Configure any of these services for ' + $origin + '. Leave unused pairs blank.') 24 18 596 25)
[void](Add-RelayControl Label 'Relay encrypts these settings for your Windows account outside the project.' 24 42 595 25)
Add-RelayGroup 83 'Resend  /  Create a sending-only key' 'https://resend.com/api-keys' 'Use the same inbox you registered with Resend. Only this address can receive mail.' 'Inbox' 'RELAY_INBOX' 'Sending key' 'RESEND_API_KEY'
Add-RelayGroup 234 ('Google  /  Web client  -  Authorized JavaScript origin: ' + $origin) 'https://console.cloud.google.com/auth/clients' ($origin + '/api/auth/callback/google') 'Google client ID' 'GOOGLE_CLIENT_ID' 'Google secret' 'GOOGLE_CLIENT_SECRET'
Add-RelayGroup 385 'GitHub  /  Register an OAuth app' 'https://github.com/settings/applications/new' ($origin + '/api/auth/callback/github') 'GitHub client ID' 'GITHUB_CLIENT_ID' 'GitHub secret' 'GITHUB_CLIENT_SECRET'
[void](Add-RelayControl Label 'Clear both fields to disable a service. Restart Relay after saving.' 24 530 590 25)
$cancel = Add-RelayControl Button 'Cancel' 355 567 100 36
$cancel.DialogResult = 'Cancel'
$form.CancelButton = $cancel
$save = Add-RelayControl Button 'Save settings' 466 567 138 36
$save.BackColor = [Drawing.Color]::FromArgb(89,66,213)
$save.ForeColor = [Drawing.Color]::White
$save.FlatStyle = 'Flat'
function Get-RelayValues {
    $values = @{}
    foreach ($item in $fields.GetEnumerator()) {
        $value = $item.Value.Text.Trim()
        if ($value) { $values[$item.Key] = $value }
    }
    foreach ($service in 'RESEND','GOOGLE','GITHUB') {
        $id = if ($service -eq 'RESEND') { 'RELAY_INBOX' } else { $service + '_CLIENT_ID' }
        $secret = if ($service -eq 'RESEND') { 'RESEND_API_KEY' } else { $service + '_CLIENT_SECRET' }
        if ($values.ContainsKey($id) -xor $values.ContainsKey($secret)) { throw "Fill in both fields for $service or leave both blank." }
    }
    if ($values.RELAY_INBOX -and $values.RELAY_INBOX -notmatch '^[^\s@,;<>]+@[^\s@,;<>]+\.[a-zA-Z]{2,}$') { throw 'Enter a single valid Resend inbox.' }
    return $values
}
$save.Add_Click({
    try { $values = Get-RelayValues }
    catch { [void][Windows.Forms.MessageBox]::Show($form,$_.Exception.Message,'Check settings'); return }
    try { Save-RelaySettings $values }
    catch { [void][Windows.Forms.MessageBox]::Show($form,'Could not save settings. Check your Windows account and local app data folder.','Relay'); return }
    $form.Close()
})
try {
    if ($SelfTest) {
        $fields.RELAY_INBOX.Text = 'tester@example.org'
        $fields.RESEND_API_KEY.Text = 'dummy-key'
        Save-RelaySettings (Get-RelayValues)
        $fields.RESEND_API_KEY.Text = 'updated'
        Save-RelaySettings (Get-RelayValues)
        if ((Read-RelaySettings).RESEND_API_KEY -ne 'updated') { throw 'Settings roundtrip failed.' }
        Write-Output 'Settings self-test passed.'
    } else { [void]$form.ShowDialog() }
} finally {
    $form.Dispose()
    if ($SelfTest -and [IO.Directory]::Exists($directory)) {
        [IO.File]::Delete($path)
        [IO.Directory]::Delete($directory)
    }
}
