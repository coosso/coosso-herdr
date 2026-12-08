#Requires -Version 7.5
[CmdletBinding()]
param([switch]$Profile)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Run ./sync.sh on this platform.' }

$generated = 'gpui-kit.d.ts', 'jsconfig.json', '.DS_Store'
$usageMonitorIgnored = $generated + 'runtime.json', '__pycache__'

function Ensure-Directory($Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Cannot sync through a link: $Path"
    }
    [IO.Directory]::CreateDirectory($Path) | Out-Null
}

function Copy-IfChanged($Source, $Destination) {
    $target = Get-Item -LiteralPath $Destination -Force -ErrorAction SilentlyContinue
    if ($target -and ($target.PSIsContainer -or ($target.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
        throw "Expected a regular file: $Destination"
    }
    if (-not $target -or $Source.Length -ne $target.Length -or
        (Get-FileHash -LiteralPath $Source.FullName).Hash -ne (Get-FileHash -LiteralPath $Destination).Hash) {
        [IO.File]::Copy($Source.FullName, $Destination, $true)
    }
}

function Sync-Mod($Source, $Destination, $Ignored) {
    Ensure-Directory $Destination
    if (Test-Path -LiteralPath $Source -PathType Container) {
        foreach ($item in Get-ChildItem -LiteralPath $Source -Force) {
            if ($item.Name -cin $Ignored) { continue }
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "Expected a regular file or directory: $($item.FullName)"
            }
            $target = Join-Path $Destination $item.Name
            if ($item.PSIsContainer) {
                Sync-Mod $item.FullName $target $Ignored
            } else {
                Copy-IfChanged $item $target
            }
        }
    }

    foreach ($item in Get-ChildItem -LiteralPath $Destination -Force) {
        $original = Join-Path $Source $item.Name
        if ($item.Name -cin $Ignored -or (Test-Path -LiteralPath $original)) { continue }
        if ($item.PSIsContainer -and -not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            Sync-Mod $original $item.FullName $Ignored
            if (Get-ChildItem -LiteralPath $item.FullName -Force | Select-Object -First 1) { continue }
        }
        Remove-Item -LiteralPath $item.FullName -Force
    }
}

function Merge-Config($Current, $Values) {
    foreach ($key in $Values.get_Keys()) {
        if ($Values[$key] -is [System.Collections.IDictionary] -and $Current[$key] -is [System.Collections.IDictionary]) {
            Merge-Config $Current[$key] $Values[$key]
        } else {
            $Current[$key] = $Values[$key]
        }
    }
}

function Get-Chord($Key) {
    $parts = $Key.Split('-')
    $modifiers = $parts | Select-Object -SkipLast 1 | Sort-Object -CaseSensitive -Unique
    "$($modifiers -join '-'):$($parts[-1])"
}

function Write-Config($Path, $Contents) {
    $Contents = $Contents.Replace("`r`n", "`n")
    $exists = [IO.File]::Exists($Path)
    if ($exists -and [IO.File]::ReadAllText($Path).Replace("`r`n", "`n") -ceq $Contents) { return }

    $temporary = Join-Path (Split-Path -LiteralPath $Path) ([IO.Path]::GetRandomFileName())
    try {
        [IO.File]::WriteAllText($temporary, $Contents)
        [IO.File]::Move($temporary, $Path, $true)
    } finally {
        [IO.File]::Delete($temporary)
    }
}

function Get-UsageMonitorDigest($Path) {
    # Match github_update.py's path order, newline normalization, and byte layout.
    [string[]]$paths = @(Get-ChildItem -LiteralPath $Path -Force -Recurse | ForEach-Object {
        $relative = [IO.Path]::GetRelativePath($Path, $_.FullName).Replace('\', '/')
        if (-not ($relative.Split('/') | Where-Object { $_ -cin $usageMonitorIgnored })) {
            if ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "Cannot hash a link: $($_.FullName)"
            }
            if (-not $_.PSIsContainer) { $relative }
        }
    })
    [Array]::Sort($paths, [StringComparer]::Ordinal)
    $digest = [Security.Cryptography.IncrementalHash]::CreateHash('SHA256')
    try {
        foreach ($relative in $paths) {
            $data = [IO.File]::ReadAllBytes((Join-Path $Path $relative))
            if ([Array]::IndexOf($data, [byte]0) -eq -1) {
                $encoding = [Text.Encoding]::Latin1
                $data = $encoding.GetBytes($encoding.GetString($data).Replace("`r`n", "`n"))
            }
            $digest.AppendData([Text.Encoding]::UTF8.GetBytes("$relative`0"))
            $digest.AppendData([Security.Cryptography.SHA256]::HashData($data))
        }
        [Convert]::ToHexStringLower($digest.GetHashAndReset())
    } finally {
        $digest.Dispose()
    }
}

function Write-UsageMonitorCheckout($State, $Destination) {
    $revision = $null
    $dirty = $false
    if ((Test-Path -LiteralPath (Join-Path $PSScriptRoot '.git')) -and
        (Get-Command git -CommandType Application -ErrorAction SilentlyContinue)) {
        $revision = git -C $PSScriptRoot rev-parse HEAD
        if ($LASTEXITCODE) { throw 'Could not read the checkout revision.' }
        $dirty = [bool](git -C $PSScriptRoot status --porcelain -- mods/usage-monitor)
        if ($LASTEXITCODE) { throw 'Could not read the Usage Monitor checkout status.' }
    }

    $installed = @{ revision = $revision; digest = Get-UsageMonitorDigest $Destination; dirty = $dirty }
    $status = @{ status = 'ready'; installedRevision = $revision }
    Write-Config (Join-Path $State 'installed.json') (($installed | ConvertTo-Json) + "`n")
    Write-Config (Join-Path $State 'status.json') (($status | ConvertTo-Json) + "`n")
}

function Apply-Profile($AppHome) {
    if (-not (Test-Path -LiteralPath (Join-Path $AppHome 'keys.json') -PathType Leaf)) {
        throw 'Open Herdr once so it can create its default key bindings.'
    }
    $files = [ordered]@{ 'settings.json' = 'settings.json'; 'keys.json' = 'keys.windows.json' }

    $updates = [ordered]@{}
    foreach ($name in $files.Keys) {
        $path = Join-Path $AppHome $name
        $current = if (Test-Path -LiteralPath $path) {
            Get-Content -LiteralPath $path -Raw | ConvertFrom-Json -AsHashtable -DateKind String -NoEnumerate
        } else {
            [ordered]@{}
        }
        if ($current -isnot [System.Collections.IDictionary]) {
            throw "Expected a JSON object: $path"
        }
        $values = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'profile' $files[$name]) -Raw |
            ConvertFrom-Json -AsHashtable -DateKind String
        if ($name -eq 'keys.json') {
            $wanted = @($values.global.get_Keys() | ForEach-Object { Get-Chord $_ })
            foreach ($section in 'global', 'terminal', 'layout:coosso-herdr') {
                $bindings = $current[$section]
                if ($null -eq $bindings) { continue }
                foreach ($key in @($bindings.get_Keys() | Where-Object { (Get-Chord $_) -cin $wanted })) {
                    $bindings.Remove($key)
                }
            }
        }
        Merge-Config $current $values
        $updates[$path] = ($current | ConvertTo-Json -Depth 100 -WarningAction Stop) + "`n"
    }

    foreach ($path in $updates.Keys) {
        Write-Config $path $updates[$path]
    }
    Write-Host 'profile: appearance, layout options, and platform shortcuts'
}

$herdr = Get-Command herdr-app -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $herdr) {
    throw 'Install Herdr Desktop and open a terminal with herdr-app on PATH.'
}

$originalHome = $env:HERDR_APP_HOME
$appHome = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($(if ($originalHome) {
    $originalHome
} elseif ($env:XDG_CONFIG_HOME) {
    Join-Path $env:XDG_CONFIG_HOME 'herdr-app'
} else {
    Join-Path $HOME '.config/herdr-app'
}))

$layouts = Join-Path $appHome 'layouts'
$mods = Join-Path $appHome 'mods'
Ensure-Directory $layouts
Ensure-Directory $mods

$env:HERDR_APP_HOME = $appHome
try {
    foreach ($source in Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'mods') -Directory -Force | Sort-Object Name) {
        $destination = Join-Path $mods $source.Name
        $lock = $null
        try {
            $ignored = $generated
            if ($source.Name -eq 'usage-monitor') {
                $ignored = $usageMonitorIgnored
                $state = Join-Path $appHome 'data/usage-monitor/github-update'
                Ensure-Directory $state
                $lock = [IO.File]::Open((Join-Path $state 'lock'), 'OpenOrCreate', 'ReadWrite', 'ReadWrite')
                try {
                    $lock.Lock(0, 1)
                } catch [IO.IOException] {
                    throw 'Usage Monitor is updating. Run sync again when it finishes.'
                }
            }
            Sync-Mod $source.FullName $destination $ignored
            # A pipeline makes PowerShell wait for the Windows GUI executable.
            & $herdr.Source check $destination | Out-Host
            if ($LASTEXITCODE) { exit $LASTEXITCODE }
            if ($lock) { Write-UsageMonitorCheckout $state $destination }
        } finally {
            if ($lock) { $lock.Dispose() }
        }
    }
} finally {
    $env:HERDR_APP_HOME = $originalHome
}

foreach ($source in Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'layouts') -Filter '*.json' -File | Sort-Object Name) {
    Copy-IfChanged $source (Join-Path $layouts $source.Name)
    Write-Host "layout: $($source.BaseName)"
}
if ($Profile) { Apply-Profile $appHome }

foreach ($item in Get-ChildItem -LiteralPath $appHome -Filter '*.error' -File) {
    throw "error: $([IO.File]::ReadAllText($item.FullName).TrimEnd())"
}
Write-Host "synced to $appHome"
