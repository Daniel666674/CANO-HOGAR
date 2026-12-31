# Arranque de las cámaras de Cano Hogar en el computador de la oficina (Windows).
#
# El grabador recibe su dirección en la red de la oficina del router, y esa dirección puede cambiar (por ejemplo
# después de un corte de luz). Este script la busca solo cada vez que el computador arranca:
#   1. Si la dirección guardada en .env (DVR_IP) sigue respondiendo, la deja.
#   2. Si no, revisa la red de la oficina, encuentra el grabador y guarda la dirección nueva en .env.
#   3. Arranca (o reinicia) Frigate y el agente con: docker compose up -d
#
# No usa la IP de internet ni abre puertos en el router: todo pasa dentro de la oficina.
# Uso: doble clic en arrancar.cmd (o déjelo en la carpeta Inicio de Windows; ver INSTALAR.md).
# Lo que hizo queda en arrancar.log, en esta misma carpeta.

$ErrorActionPreference = "Stop"
Set-Location -Path $PSScriptRoot
$envFile = Join-Path $PSScriptRoot ".env"
$logFile = Join-Path $PSScriptRoot "arrancar.log"

function Log([string]$text) {
  $line = "{0}  {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $text
  Write-Host $line
  Add-Content -Path $logFile -Value $line
}

if (-not (Test-Path $envFile)) { Log "Falta el archivo .env (copie .env.example como .env y llénelo)."; exit 1 }
$lines = [IO.File]::ReadAllLines($envFile)
function EnvValue([string]$key) {
  foreach ($l in $lines) { if ($l -match "^\s*$key\s*=(.*)$") { return $Matches[1].Trim() } }
  return ""
}

# ¿Hay algo escuchando en ese puerto? (respuesta rápida, sin esperar 20 segundos por cada dirección)
function PortOpen([string]$ip, [int]$port, [int]$ms = 700) {
  $c = New-Object Net.Sockets.TcpClient
  try { return $c.ConnectAsync($ip, $port).Wait($ms) -and $c.Connected } catch { return $false } finally { $c.Close() }
}

# ¿Es un grabador Hikvision? Le pregunta su modelo con el usuario de solo vista (si el grabador lo permite).
function DvrModel([string]$ip, [string]$user, [string]$pass) {
  if (-not $user -or -not $pass) { return "" }
  try {
    $cred = New-Object Management.Automation.PSCredential($user, (ConvertTo-SecureString $pass -AsPlainText -Force))
    $r = Invoke-WebRequest -Uri "http://$ip/ISAPI/System/deviceInfo" -Credential $cred -UseBasicParsing -TimeoutSec 4
    if ($r.Content -match "<model>([^<]+)</model>") { return $Matches[1] }
  } catch { }
  return ""
}

# Las redes de este computador (Wi-Fi o cable), sin las internas de Docker/WSL.
function OfficeNetworks {
  Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -notmatch "^(127\.|169\.254\.)" -and $_.InterfaceAlias -notmatch "vEthernet|WSL|Docker|Loopback" -and $_.PrefixLength -ge 16 } |
    ForEach-Object { ($_.IPAddress -split "\.")[0..2] -join "." } | Select-Object -Unique
}

function FindDvr([string]$user, [string]$pass) {
  $found = @()
  foreach ($net in OfficeNetworks) {
    Log "Buscando el grabador en la red $net.x ..."
    # Se tocan las 254 direcciones a la vez en el puerto de video (554) y se espera 1,5 segundos.
    $tries = @{}
    foreach ($i in 1..254) {
      $c = New-Object Net.Sockets.TcpClient
      $tries["$net.$i"] = @{ client = $c; task = $c.ConnectAsync("$net.$i", 554) }
    }
    Start-Sleep -Milliseconds 1500
    foreach ($ip in $tries.Keys) {
      $t = $tries[$ip]
      if ($t.task.IsCompleted -and -not $t.task.IsFaulted -and $t.client.Connected) { $found += $ip }
      $t.client.Close()
    }
  }
  if ($found.Count -eq 0) { return "" }
  Log ("Equipos con video en la red: " + ($found -join ", "))
  # El mejor candidato: el que dice ser el grabador (modelo DS-71…); luego el que tiene además el puerto 8000 de Hikvision.
  foreach ($ip in $found) { $m = DvrModel $ip $user $pass; if ($m -match "^DS-7") { Log "Grabador encontrado: $ip (modelo $m)."; return $ip } }
  foreach ($ip in $found) { if (PortOpen $ip 8000) { Log "Grabador probable: $ip (responde como Hikvision)."; return $ip } }
  if ($found.Count -eq 1) { Log "Único equipo con video: $($found[0])."; return $found[0] }
  Log "Hay varios equipos con video y ninguno se identificó como el grabador. Escriba DVR_IP en .env a mano."
  return ""
}

$user = EnvValue "DVR_USUARIO"
$pass = EnvValue "CAMARAS_CLAVE"
$saved = EnvValue "DVR_IP"

if ($saved -and (PortOpen $saved 554 1500)) {
  Log "El grabador sigue en $saved."
} else {
  if ($saved) { Log "El grabador ya no responde en ${saved}; se busca de nuevo." }
  $ip = FindDvr $user $pass
  if ($ip -and $ip -ne $saved) {
    $out = @(); $done = $false
    foreach ($l in $lines) { if ($l -match "^\s*DVR_IP\s*=") { $out += "DVR_IP=$ip"; $done = $true } else { $out += $l } }
    if (-not $done) { $out += "DVR_IP=$ip" }
    # Sin BOM, para que Docker lea bien el archivo.
    [IO.File]::WriteAllLines($envFile, $out, (New-Object Text.UTF8Encoding($false)))
    Log "Dirección del grabador guardada en .env: $ip"
  } elseif (-not $ip) {
    Log "No se encontró el grabador. ¿Está prendido y conectado al mismo router que este computador?"
  }
}

# Docker Desktop tarda en arrancar después de prender el computador: se espera hasta 5 minutos.
$ready = $false
foreach ($i in 1..60) {
  docker info *> $null
  if ($LASTEXITCODE -eq 0) { $ready = $true; break }
  Start-Sleep -Seconds 5
}
if (-not $ready) { Log "Docker no arrancó. Abra Docker Desktop y vuelva a ejecutar arrancar.cmd."; exit 1 }

docker compose up -d 2>&1 | ForEach-Object { Log "$_" }
Log "Listo."
