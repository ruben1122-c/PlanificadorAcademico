# Despliegue en Azure (VM + Docker Compose)

Una sola VM de Azure ejecuta tres contenedores: `web` (Caddy con el frontend y proxy de `/api`), `api` y `worker`. GitHub Actions construye las imágenes, las publica en GHCR y las despliega por SSH.

Variables usadas en esta guía: `SITE_ADDRESS` (host público de la VM), `IMAGE_TAG`, `GHCR_OWNER`, y los secretos de GitHub `VM_HOST`, `VM_USER`, `VM_SSH_KEY` y `VM_KNOWN_HOSTS`.

> **Costo:** la cuenta gratuita de Azure incluye 750 horas al mes de una VM `Standard_B1s` o `Standard_B2ats_v2` (Linux, x64) durante 12 meses. En algunas regiones, como `eastus`, `B1s` no está disponible y el tamaño gratuito es `Standard_B2ats_v2`. Una suscripción gratuita bloquea muchos tamaños: comprueba cuáles puedes usar en tu región con el comando de abajo. Fuera de la oferta, `Standard_B2s` (4 GB) cuesta unos 30–40 USD al mes. Para dejar de pagar cómputo sin borrar nada: `az vm deallocate -g rg-planificador -n vm-planificador`. El disco y la IP pública Standard siguen cobrando una tarifa pequeña.

## 1. Crear la VM

Elige un nombre DNS único (`<nombre>`) y una región que tu suscripción permita. Para ver qué tamaños `B` están disponibles en una región:

```bash
az vm list-skus --location eastus --resource-type virtualMachines --size Standard_B --query '[?length(restrictions)==`0`].name' -o tsv
```

Usa `Standard_B1s` o `Standard_B2ats_v2`, siempre **x64** (no `B2pts_v2`, que es Arm64): las imágenes del pipeline solo se construyen para x64.

```bash
az login
az account set --subscription "<id o nombre de la suscripción>"
az group create -n rg-planificador -l eastus
az vm create -g rg-planificador -n vm-planificador \
  --image Ubuntu2204 --size Standard_B2ats_v2 \
  --admin-username azureuser --generate-ssh-keys \
  --public-ip-sku Standard --public-ip-address-dns-name <nombre>
az vm open-port -g rg-planificador -n vm-planificador --port 80 --priority 1010
az vm open-port -g rg-planificador -n vm-planificador --port 443 --priority 1020
```

El puerto 22 queda abierto por defecto. El host público será `<nombre>.eastus.cloudapp.azure.com` (cambia `eastus` si usaste otra región). Ese valor es tu `SITE_ADDRESS` y `VM_HOST`.

## 2. Instalar Docker en la VM

```bash
ssh azureuser@<nombre>.eastus.cloudapp.azure.com
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker azureuser
```

Con 1 GB de RAM (`B1s` o `B2ats_v2`), añade 2 GB de swap para que el worker no se quede sin memoria:

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
exit
```

Vuelve a entrar por SSH para que el grupo `docker` tenga efecto.

## 3. Configurar el entorno en la VM

Copia `deploy/.env.example` a `~/planificador/.env` en la VM y completa todos los valores:

```bash
ssh azureuser@<nombre>.eastus.cloudapp.azure.com 'mkdir -p ~/planificador'
scp deploy/.env.example azureuser@<nombre>.eastus.cloudapp.azure.com:~/planificador/.env
ssh azureuser@<nombre>.eastus.cloudapp.azure.com 'nano ~/planificador/.env'
```

- `GHCR_OWNER`: tu usuario u organización de GitHub, en minúsculas.
- `SITE_ADDRESS`, `FRONTEND_ORIGIN` y `AUTH_CONFIRM_REDIRECT_URL`: usa el mismo host, con `https://` en las dos últimas.
- El archivo debe existir antes del primer despliegue. `IMAGE_TAG` lo fija el pipeline.

## 4. Configurar Supabase

En Supabase Auth, agrega `https://<host>/iniciar-sesion` a las URL de redirección permitidas y fija `https://<host>` como Site URL. Para usuarios externos configura SMTP, como indica el README principal.

## 5. Aplicar migraciones (manual)

Los SQL se entregan aparte y el pipeline no los aplica. Desde tu máquina, con los archivos en `backend/supabase/migrations/` y `DATABASE_URL` de producción:

```bash
cd backend
DATABASE_URL="<url de producción>" python -m scripts.apply_migrations
```

## 6. Secretos de GitHub

Crea una llave solo para el despliegue, fuera del repositorio, y autorízala en la VM:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/planificador_deploy -N "" -C "github-deploy"
ssh-copy-id -f -i ~/.ssh/planificador_deploy.pub azureuser@<nombre>.eastus.cloudapp.azure.com
```

Carga los secretos (desde la carpeta del repositorio, o añade `-R <owner>/<repo>`):

```bash
gh secret set VM_HOST --body "<nombre>.eastus.cloudapp.azure.com"
gh secret set VM_USER --body "azureuser"
gh secret set VM_SSH_KEY < ~/.ssh/planificador_deploy
ssh-keyscan -t ed25519 <nombre>.eastus.cloudapp.azure.com | gh secret set VM_KNOWN_HOSTS
```

`VM_KNOWN_HOSTS` fija la huella de la VM para que el pipeline rechace un servidor distinto. Confía en la huella tal como la ve tu máquina en este momento, así que ejecútalo desde una red de confianza y, si quieres, compara con `ssh-keygen -lf` de lo que guardaste al conectar en el paso 2.

## 7. Desplegar

Cada push a `main` ejecuta tests, publica `ghcr.io/<owner>/planificador-api` y `planificador-web` con el SHA del commit como tag, y despliega en la VM. El último paso consulta `https://<host>/api/v1/health` durante 60 s; si no responde, el job termina en rojo.

Para ver el estado en la VM:

```bash
cd ~/planificador && docker compose ps && docker compose logs -f --tail=100 api worker
```

## 8. Rollback

La forma recomendada es volver a ejecutar el despliegue de un commit anterior: en GitHub, **Actions → CI/CD → run de ese commit → Re-run jobs**. Así el pipeline usa un token nuevo y vuelve a descargar la imagen de ese SHA.

Si la imagen de ese SHA todavía está en la VM (el pipeline conserva siete días las imágenes sin uso), puedes volver sin descargar nada:

```bash
cd ~/planificador
docker images --format '{{.Repository}}:{{.Tag}}' | grep planificador
IMAGE_TAG=<sha anterior> docker compose up -d
```

El pipeline cierra la sesión de GHCR al terminar, por lo que un `docker compose pull` manual falla con `denied`: usa la opción de Re-run.

## Seguridad

- El puerto 22 está abierto a todo Internet y solo acepta llave. Para limitarlo a tu IP: `az network nsg rule update -g rg-planificador --nsg-name vm-planificadorNSG -n default-allow-ssh --source-address-prefixes <tu IP>/32`. Si lo limitas, el despliegue desde GitHub Actions dejará de funcionar mientras no abras el acceso de nuevo.
- Los secretos de la aplicación solo viven en `~/planificador/.env` de la VM. Ninguna imagen los contiene.
- Instala actualizaciones del sistema de forma periódica (`sudo apt update && sudo apt upgrade`).
