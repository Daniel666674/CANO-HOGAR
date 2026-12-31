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
- El usuario de solo vista en vivo del grabador y su clave (la IP no hace falta: se busca sola).

## Antes de empezar, en el computador de Cano Hogar (Lenovo, Windows 11 Home, AMD A12, 8 GB)

Sirve, con estos ajustes. El grabador ya graba el video, así que este computador solo reconoce personas y vehículos y
manda la foto: no necesita disco grande.

1. **Que nunca se duerma:** Configuración → Sistema → Energía → «Suspender» y «Apagar pantalla»: **Nunca** (enchufado).
   Panel de control → Opciones de energía → «Elegir el comportamiento al cerrar la tapa»: **No hacer nada**.
   Al ser portátil, su batería sirve de UPS si se va la luz un rato.
2. **Virtualización activa** (la necesita Docker): Administrador de tareas → Rendimiento → CPU → «Virtualización:
   Habilitado». Si dice «Deshabilitado», se activa en la BIOS (SVM / AMD-V).
3. **Que arranque solo después de un reinicio de Windows:** Docker solo arranca cuando alguien inicia sesión. Use un
   usuario de Windows con inicio de sesión automático (o pídale al técnico de sistemas que lo deje así).
4. **Limitar la memoria de Docker** para que el equipo no se ponga lento: cree el archivo
   `C:\Users\<usuario>\.wslconfig` con:
   ```
   [wsl2]
   memory=3GB
   processors=3
   ```
5. **En el grabador Hikvision (DS-7108HQHI-M1)**, con la clave de administrador (la tiene el técnico que lo instaló):
   - Cree un usuario nuevo, por ejemplo `camaras`, tipo **Operador**, solo con permiso de **vista en vivo**. Así no hay
     que usar ni conocer la clave del técnico, y se puede quitar en cualquier momento.
   - **La IP no hace falta.** La del internet de la oficina no se usa nunca (la app Hilook usa la nube de Hikvision y
     este sistema solo llama hacia afuera). La del grabador dentro de la oficina la busca sola `arrancar.cmd` cada vez
     que el computador prende, aunque el router se la cambie.
   - Recomendado (opcional): que el técnico le deje al grabador una dirección fija dentro de la oficina (Configuración
     → Red → quitar «DHCP»), o que la reserve en el router. No afecta la app Hilook.
   - Revise que la **subtransmisión** (Sub Stream) de cada canal esté activa: es la que se usa para reconocer.
   - No le quite internet al grabador: la app Hilook del celular lo necesita.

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
   - `DVR_USUARIO` y `CAMARAS_CLAVE`: el usuario de solo vista en vivo y su clave. Se escriben solo aquí, en este
     computador: no se mandan por chat ni por correo.
   - `DVR_IP`: déjela vacía; `arrancar.cmd` la busca y la llena sola.
   - `GRABACIONES`: solo si se graba video en este computador (en Cano Hogar no hace falta).
3. Abra `frigate/config.yml`: ya viene listo para el grabador. Deje sin `#` un bloque por cada canal que tenga cámara
   y póngale el nombre que debe aparecer en la app (`entrada`, `muelle`, `bodega`…).

## Paso 4: arrancar

Doble clic en **`arrancar.cmd`**. Busca el grabador en la red de la oficina, guarda su dirección en `.env` y arranca
Frigate y el agente. Lo que hizo queda escrito en `arrancar.log`.

**Para que arranque solo cada vez que prende el computador:** clic derecho en `arrancar.cmd` → «Crear acceso
directo». Presione `Windows + R`, escriba `shell:startup` y Enter, y mueva el acceso directo a esa carpeta.

Si el router le cambia la dirección al grabador, al siguiente arranque se encuentra sola. Para hacerlo sin reiniciar:
doble clic en `arrancar.cmd` otra vez.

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
| «Frigate no responde» | `docker compose logs frigate`. Casi siempre es la clave del usuario de cámaras en `.env`. |
| `arrancar.log` dice «No se encontró el grabador» | El grabador y el computador deben estar en el mismo router (no en el Wi-Fi de invitados). Revise que el grabador esté prendido y vuelva a ejecutar `arrancar.cmd`. |
| «Hay varios equipos con video» | Escriba `DVR_IP` en `.env` a mano (la muestra la herramienta SADP de Hikvision) o pídale al técnico la dirección fija. |
| Una cámara no aparece | Revise su bloque en `frigate/config.yml` y reinicie: `docker compose restart frigate`. |
| El computador va lento | Baje `fps` a 3 en `detect`, o use la detección con la tarjeta gráfica Intel (ver `config.yml`). |

## Seguridad

- Cambie la clave de fábrica de cada cámara y del grabador.
- En el router, bloquee la salida a internet de las cámaras (muchas mandan video a la nube del fabricante).
- El archivo `.env` tiene claves: no lo comparta ni lo suba a internet.
- Ley 1581: letreros de «Zona videovigilada», aviso por escrito a los empleados y nada de cámaras en baños o vestieres.
