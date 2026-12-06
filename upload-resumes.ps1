$ErrorActionPreference = 'Stop'
$api = 'http://localhost:5000'
$mapPath = '.\evaluation\resume-id-map.json'

if (-not $env:STUDENT_TOKEN) {
    throw 'Set $env:STUDENT_TOKEN to a student JWT in this PowerShell session first.'
}

# filename -> resume id; finished uploads are never repeated
$map = [ordered]@{}
if (Test-Path -LiteralPath $mapPath) {
    $existing = Get-Content -LiteralPath $mapPath -Raw | ConvertFrom-Json
    foreach ($p in $existing.PSObject.Properties) { $map[$p.Name] = $p.Value }
}

$files = @(Get-ChildItem -LiteralPath '.\test-resumes' -Filter '*.pdf' -File | Sort-Object Name)
if ($files.Count -ne 10) { throw "Expected exactly 10 PDF files in .\test-resumes; found $($files.Count)." }

foreach ($file in $files) {
    if ($map.Contains($file.Name)) {
        Write-Host "Skipping $($file.Name): already uploaded as resume $($map[$file.Name])" -ForegroundColor DarkGray
        continue
    }
    Write-Host "Uploading $($file.Name)..." -ForegroundColor Cyan
    $response = & curl.exe --fail-with-body -sS -X POST "$api/resumes" `
        -H "Authorization: Bearer $env:STUDENT_TOKEN" `
        -F "resume=@$($file.FullName);type=application/pdf"
    if ($LASTEXITCODE -ne 0) {
        throw "Upload failed for $($file.Name). Response: $response. Fix the cause and re-run; finished uploads are skipped."
    }
    $id = ($response | ConvertFrom-Json).id
    $map[$file.Name] = $id
    $map | ConvertTo-Json | Set-Content -LiteralPath $mapPath
    Write-Host "  -> resume id $id" -ForegroundColor Green
}
Write-Host "Done. Mapping saved to $mapPath" -ForegroundColor Green