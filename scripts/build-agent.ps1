Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
# Build the portable agent exe (Windows). Requires Rust toolchain.
Set-Location (Join-Path $PSScriptRoot "..\agent")
cargo build --release
Write-Host "Built: $(Resolve-Path .\target\release\rsb-agent.exe)"
