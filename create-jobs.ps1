$ErrorActionPreference = 'Stop'
$api = 'http://localhost:5000'

if (-not $env:RECRUITER_TOKEN) {
    throw 'Set $env:RECRUITER_TOKEN to a recruiter JWT in this PowerShell session first.'
}

$jobs = @(
    @{ code = 'J01'; body = @{ title = 'Backend Developer'; description = 'Build and maintain backend services, design reliable APIs, and work with persistent data stores and containerized development environments. Candidates should demonstrate practical implementation evidence rather than only listing technologies.'; required_skills = @('Node.js','PostgreSQL','REST APIs','Docker','Redis') } },
    @{ code = 'J02'; body = @{ title = 'Frontend Engineer'; description = 'Build accessible and responsive browser interfaces using component-based UI development. Demonstrate reusable components, typed application code, browser fundamentals, and styling.'; required_skills = @('React','TypeScript','JavaScript','CSS','Accessibility') } },
    @{ code = 'J03'; body = @{ title = 'Machine Learning Engineer'; description = 'Develop reproducible machine-learning workflows, train and compare models, prepare features, and evaluate model quality using appropriate metrics.'; required_skills = @('Python','PyTorch','scikit-learn','ML pipelines','model evaluation') } },
    @{ code = 'J04'; body = @{ title = 'DevOps Engineer'; description = 'Automate infrastructure and deployments, operate containerized workloads, and maintain reliable Linux-based delivery pipelines.'; required_skills = @('Linux','Docker','Kubernetes','CI/CD','Terraform') } },
    @{ code = 'J05'; body = @{ title = 'Full-Stack Engineer'; description = 'Deliver application features across a browser frontend and backend services, including API design, persistent storage, typed application code, and repeatable containerized development.'; required_skills = @('React','Node.js','PostgreSQL','REST APIs','TypeScript','Docker') } }
)

$created = foreach ($job in $jobs) {
    $json = $job.body | ConvertTo-Json -Depth 5 -Compress
    $result = Invoke-RestMethod -Method Post -Uri "$api/jobs" `
        -Headers @{ Authorization = "Bearer $env:RECRUITER_TOKEN" } `
        -ContentType 'application/json' -Body $json
    [pscustomobject]@{ code = $job.code; id = $result.id; title = $result.title }
}

Write-Host 'Created job IDs (save this mapping for labels.json):' -ForegroundColor Green
$created | Format-Table -AutoSize
