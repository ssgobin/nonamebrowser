param([Parameter(Mandatory)][string]$CertificatePath)

$ErrorActionPreference = 'Stop'
$certificate = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($CertificatePath)
$store = [System.Security.Cryptography.X509Certificates.X509Store]::new('Root', 'CurrentUser')
$store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
$thumbprint = $certificate.Thumbprint
$findType = [System.Security.Cryptography.X509Certificates.X509FindType]::FindByThumbprint
$ownsEntry = $false
try {
    if ($store.Certificates.Find($findType, $thumbprint, $false).Count -ne 0) {
        throw 'A raiz de teste ja existe no armazenamento de certificados.'
    }
    $ownsEntry = $true
    # Usa a ferramenta nativa para a operação no armazenamento CurrentUser.
    $installResult = & certutil.exe -user -f -addstore Root $CertificatePath
    if ($LASTEXITCODE -ne 0) { throw ($installResult -join [Environment]::NewLine) }
    if ($store.Certificates.Find($findType, $thumbprint, $false).Count -ne 1) {
        throw 'Nao foi possivel confirmar a confianca da raiz de teste.'
    }
    [Console]::WriteLine('ready')
    # O EOF também encerra a concessão quando o processo chamador termina.
    [void][Console]::ReadLine()
} finally {
    try {
        if ($ownsEntry) {
            $store.Remove($certificate)
            if ($store.Certificates.Find($findType, $thumbprint, $false).Count -ne 0) {
                throw 'A raiz de teste nao foi removida do armazenamento de certificados.'
            }
        }
    } finally {
        $store.Close()
        $certificate.Dispose()
    }
}
