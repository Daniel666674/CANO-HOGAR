# Cámaras de Cano Hogar: instalación en el computador de la oficina

El computador de la oficina graba el video y reconoce personas y vehículos. A la app solo le manda avisos y fotos
pequeñas. **El video nunca sale de la oficina** y no se abre ningún puerto del router.

```
Cámaras ──(red de la oficina)──► Computador de la oficina
                                  ├─ Frigate: graba y reconoce (todo local)
                                  └─ Agente: avisa a la app (solo conexiones de salida)
                                          ▼
                                  App ──► Sofía por WhatsApp
```

## Lo que se necesita

- El computador prendido siempre, idealmente con UPS (batería de respaldo).
- Docker Desktop (Windows o Mac) o Docker (Linux).
- Un disco con espacio para el video. Ocho cámaras, grabando solo cuando hay movimiento, usan entre 1 y 2 TB en dos semanas.
- La IP de cada cámara (o del grabador) y su clave.

## Paso 1: la clave del agente (la crea el administrador de la app)

1. Genere una clave larga al azar. En Windows, en PowerShell:
   ```powershell
   -join ((48..57)+(65..90)+(97..122) | Get-Random -Count 40 | % {[char]$_})
   ```
2. En Vercel → el proyecto de la app → Settings → Environment Variables, cree **CAMARAS_TOKEN** con esa clave
   (entorno Production) y vuelva a desplegar.
3. Guarde la clave para el paso 3. **No la mande por chat ni por correo.**

## Paso 2: instalar Docker

- Windows: instale **Docker Desktop** (docker.com) y acepte activar WSL 2. En Configuración de Docker Desktop marque
  «Start Docker Desktop when you sign in» para que arranque solo.
- Linux: `sudo apt install docker.io docker-compose-v2`.

## Paso 3: copiar y llenar los archivos

1. Copie la carpeta `agente-camaras` al computador (por ejemplo a `C:\camaras`).
2. Copie `.env.example` como `.env` y llénelo:
   - `APP_URL`: la dirección de la app.
   - `CAMARAS_TOKEN`: la clave del paso 1.
   - `CAMARAS_CLAVE`: la clave de las cámaras o del grabador.
   - `GRABACIONES`: dónde guardar el video (ideal: un disco aparte, por ejemplo `D:/grabaciones`).
3. Abra `frigate/config.yml` y deje un bloque por cámara con su IP. Hay ejemplos para Hikvision y Dahua.
   El nombre de cada bloque (`muelle`, `bodega_1`…) es el que aparece en la app.

## Paso 4: arrancar

En una terminal, dentro de la carpeta:

```bash
docker compose up -d
```

Revise que el agente se conectó:

```bash
docker compose logs -f agente
```

Debe decir `Agente de cámaras 1.0.0` y no mostrar errores. En un minuto, en la app → **Cámaras**, el computador
aparece como **Conectado**, con sus cámaras.

## Paso 5: dejarlo listo en la app

En la app → **Cámaras**:

1. Póngale a cada cámara un nombre claro y su **zona**. La zona **Muelle** toma una foto cada vez que se despacha un
   pedido; queda en el pedido como prueba.
2. En **Horario y alertas** ponga el horario real de la bodega. Fuera de ese horario, si una cámara ve a una persona o
   un vehículo, Sofía les manda la foto a los administradores por WhatsApp.
3. Pruebe el botón **📷 Foto ahora** de cada cámara.
4. Por WhatsApp, escríbale a Sofía «muéstrame el muelle».

## Ver el video completo

Desde el mismo computador: <http://localhost:8971>. La primera vez Frigate muestra en el registro la clave del
usuario `admin`:

```bash
docker compose logs frigate | grep -i password
```

## Si algo falla

| Lo que pasa | Qué hacer |
|---|---|
| La app dice «Desconectado» | ¿El computador está prendido y con internet? `docker compose ps` debe mostrar los dos servicios «running». |
| El registro dice «La clave no coincide» | `CAMARAS_TOKEN` en `.env` debe ser igual a la de Vercel. Después: `docker compose up -d`. |
| «Frigate no responde» | `docker compose logs frigate`. Casi siempre es una IP o una clave de cámara equivocada en `config.yml`. |
| Una cámara no aparece | Revise su bloque en `frigate/config.yml` y reinicie: `docker compose restart frigate`. |
| El computador va lento | Baje `fps` a 3 en `detect`, o use la detección con la tarjeta gráfica Intel (ver `config.yml`). |

## Seguridad

- Cambie la clave de fábrica de cada cámara y del grabador.
- En el router, bloquee la salida a internet de las cámaras (muchas mandan video a la nube del fabricante).
- El archivo `.env` tiene claves: no lo comparta ni lo suba a internet.
- Ley 1581: letreros de «Zona videovigilada», aviso por escrito a los empleados y nada de cámaras en baños o vestieres.
