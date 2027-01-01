# Billsr: Deployment on AWS

This guide deploys Billsr to an AWS EC2 instance (Ubuntu 24.04 LTS) using Nginx, PM2 and HTTPS.

Replace `billsr.neo-soft.in` with your domain, `/var/www/billsr` with your path, and `<ec2-public-ip>` with the instance's public IP if they differ.

---

## 1. Launch and configure EC2

1. **Instance:** Ubuntu 24.04 LTS (`t3.small` or `t3.micro` for testing).
2. **Security group, inbound rules** (AWS console: **EC2 → Instances → select instance → Security → Security group → Edit inbound rules**):
   - **22 (SSH)**: My IP only.
   - **80 (HTTP)**: `0.0.0.0/0`.
   - **443 (HTTPS)**: `0.0.0.0/0`.
   - **Do not open port 3000.** Nginx reaches the backend on `127.0.0.1:3000` and handles all public traffic.
3. **Outbound rules:** keep the default (all traffic). The backend needs to reach MongoDB Atlas, AWS S3 and the GoDaddy Titan SMTP server (`smtpout.secureserver.net:465`).
4. **DNS:** point the domain's `A` record at the EC2 public IP before step 7.

Connect to the instance from your computer (replace the key file and IP):

```bash
ssh -i ~/path/to/your-key.pem ubuntu@<ec2-public-ip>
```

---

## 2. Install Node.js, Nginx and PM2

```bash
sudo apt update && sudo apt upgrade -y
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs nginx git
sudo npm install -g pm2
```

---

## 3. Clone and build Billsr

```bash
sudo mkdir -p /var/www/billsr
sudo chown -R $USER:$USER /var/www/billsr
git clone https://github.com/naveenjoshy/billsr.git /var/www/billsr

cd /var/www/billsr

# Installs the tested versions for both folders, from the one lock file at the top.
# The first line clears folders left by the older per-folder install, which would take priority.
rm -rf backend/node_modules frontend/node_modules
MONGOMS_DISABLE_POSTINSTALL=1 npm ci   # no test database download on the server
npm run build
```

---

## 4. Configure the backend environment

Generate each secret with:

```bash
openssl rand -hex 64
```

Run it once for `JWT_SECRET`, once for `JWT_REFRESH_SECRET` and once for `OTP_SECRET`. Use a different value each time.

Create the environment file. `server.js` loads `.env.local` automatically, so the file must be in the `backend` folder:

```bash
cd /var/www/billsr/backend
sudo nano .env.local
```

Paste these lines, replacing the placeholders. Then press `Ctrl+O`, `Enter` to save, and `Ctrl+X` to exit.

```env
PORT=3000
NODE_ENV=production
CLIENT_URL=https://billsr.neo-soft.in

# MongoDB (Atlas or local)
MONGODB_URI=mongodb+srv://<user>:<password>@<cluster>.mongodb.net/billsr
MONGODB_DB=billsr

# Auth and OTP secrets (generate each with: openssl rand -hex 64)
JWT_SECRET=replace_with_long_random_secret
JWT_REFRESH_SECRET=replace_with_another_long_random_secret
OTP_SECRET=replace_with_a_third_long_random_secret

# AWS S3 (image uploads)
AWS_REGION=ap-south-1
AWS_BUCKET_NAME=your-bucket-name
AWS_ACCESS_KEY_ID=your-access-key
AWS_SECRET_ACCESS_KEY=your-secret-key

# Email OTP (GoDaddy Titan SMTP)
SMTP_HOST=smtpout.secureserver.net
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=noreply@yourdomain.com
SMTP_PASS=your-titan-password
SMTP_FROM="Billsr <noreply@yourdomain.com>"
OTP_TTL_SECONDS=300
OTP_DEV_LOG=false
```

> **Important**
> - **`OTP_SECRET` is required.** `server.js` refuses to start without it.
> - **`CLIENT_URL` must be the exact site address** (with `https://`). The API and the live-update socket both check it.
> - **`NODE_ENV=production` requires HTTPS.** Auth cookies are marked `secure`, and browser GPS (`AgentCustomerOnboardingPage`) and camera QR scanning (`QrScannerModal`) only work on HTTPS. Finish step 7 before using the app. To test temporarily over plain `http://<ec2-ip>`, set `NODE_ENV=development` until SSL is enabled.

To change these values later, open the same file again and restart the API (step 9):

```bash
sudo nano /var/www/billsr/backend/.env.local
```

---

## 5. Start the backend with PM2

```bash
cd /var/www/billsr/backend
pm2 start server.js --name billsr-api
pm2 save
pm2 startup
```

`pm2 startup` prints a `sudo env PATH=...` command. Run that command so the API starts again after a reboot.

Check the API from the server:

```bash
curl http://127.0.0.1:3000/health
```

View the API logs if something fails:

```bash
pm2 logs billsr-api
```

---

## 6. Configure Nginx

Open the site file (it is created by this command):

```bash
sudo nano /etc/nginx/sites-available/billsr
```

Paste this configuration. Then press `Ctrl+O`, `Enter` to save, and `Ctrl+X` to exit.

```nginx
server {
    listen 80;
    server_name billsr.neo-soft.in;

    root /var/www/billsr/frontend/dist;
    index index.html;

    client_max_body_size 10M;

    # REST API
    location /api/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # Live updates (Socket.IO). Without this block, the app falls back to the
    # React page for /socket.io and bank screens stop updating live.
    location /socket.io/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600s;
    }

    # React app (single-page routing)
    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

Enable the site, remove the default site, and reload Nginx:

```bash
sudo ln -s /etc/nginx/sites-available/billsr /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
```

To view or edit the site config later:

```bash
sudo nano /etc/nginx/sites-available/billsr
```

---

## 7. Enable HTTPS with Let's Encrypt (Certbot)

After the DNS `A` record points to the EC2 public IP:

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d billsr.neo-soft.in
```

Certbot changes the Nginx config for HTTPS and sets up automatic renewal. Add `-d www.billsr.neo-soft.in` only if that DNS record exists.

Check that automatic renewal works:

```bash
sudo certbot renew --dry-run
```

To see the HTTPS changes Certbot made, open the site file again:

```bash
sudo nano /etc/nginx/sites-available/billsr
```

---

## 8. Verify the deployment

Run these from your own computer:

```bash
# API through Nginx (expect 401 when not logged in)
curl -s -o /dev/null -w "%{http_code}\n" https://billsr.neo-soft.in/api/auth/me

# Live-update socket (expect output starting with 0{)
curl -s "https://billsr.neo-soft.in/socket.io/?EIO=4&transport=polling" | head -c 60; echo

# Port 3000 must not be reachable from the internet (expect no connection)
curl -s -m 8 -o /dev/null -w "%{http_code}\n" http://<ec2-public-ip>:3000/health
```

Then log in at `https://billsr.neo-soft.in` in two windows. Record a collection in one, and the bank homepage in the other should update without a reload.

---

## 9. Redeploy after new code or config changes

Updating to the release that adds agent phone approval? Agents can still sign in on the website for now. If that is switched off, do this **before** that deploy:

1. Ask every agent to open the web app with a network connection and check that no collection is waiting to upload or marked **Failed**. Both exist only in that browser and cannot be uploaded afterwards. For failed ones, the agent taps **Failed**, notes down the details shown before confirming, and records each one where money really changed hands, deposit or withdrawal, again before you deploy. Tell the bank about any that still fail.
2. Give each agent the Billsr Agent Android app.

After the deploy, each agent signs in on the phone once, and their bank approves the phone on the Agents screen.

When new code is pushed to GitHub:

```bash
cd /var/www/billsr
git pull
# Installs the tested versions for both folders, from the one lock file at the top.
# The first line clears folders left by the older per-folder install, which would take priority.
rm -rf backend/node_modules frontend/node_modules
MONGOMS_DISABLE_POSTINSTALL=1 npm ci   # no test database download on the server
npm run build
# One-time after the receipt-number change: gives existing agents a receipt code. Run it before the restart.
node backend/scripts/backfillAgentReceiptCodes.js
# One-time after the audit retention change: sets each audit row's expiry. Run it before the restart.
node backend/scripts/backfillAuditExpiry.js
pm2 restart billsr-api
```

If the backend `.env.local` changed, open it and restart the API:

```bash
sudo nano /var/www/billsr/backend/.env.local
pm2 restart billsr-api
```

If the Nginx config changed, open it, test it, and reload Nginx:

```bash
sudo nano /etc/nginx/sites-available/billsr
sudo nginx -t && sudo systemctl reload nginx
```

---

## Troubleshooting

| Symptom | Likely cause |
| :--- | :--- |
| Backend exits on start with a secret error | `OTP_SECRET`, `JWT_SECRET` or `JWT_REFRESH_SECRET` missing from `backend/.env.local` (open it with `sudo nano /var/www/billsr/backend/.env.local`) |
| Login works but bank screens don't update live | `/socket.io/` block missing from the Nginx config (open it with `sudo nano /etc/nginx/sites-available/billsr`) |
| Login cookies don't stick | Site not on HTTPS, or `CLIENT_URL` doesn't match the site address |
| `/socket.io` returns HTML | Nginx is serving the React app for that path (step 6) |
| GPS or camera doesn't work | Site not on HTTPS (step 7) |

---

## Database backup

The free Atlas tier takes no backups. Follow [Daily database backup](Free_Tier_Deployment_Oracle.md#daily-database-backup); the steps are the same on this server.
