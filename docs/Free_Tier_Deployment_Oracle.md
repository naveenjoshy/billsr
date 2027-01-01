# Billsr: Free-Tier Deployment on Oracle Cloud

This guide moves Billsr from AWS EC2 to a free Oracle Cloud VM. It keeps:

- **The domain** `billsr.neo-soft.in` (DNS stays where it is, only the `A` record changes).
- **Email OTP** through the existing GoDaddy Titan SMTP account (`smtpout.secureserver.net:465`).
- **The database** on MongoDB Atlas (free M0 tier, already in use).

Replace `<oracle-public-ip>` with the VM's public IP from step 2.

---

## 0. What you need

- A **GoDaddy** login (for the `neo-soft.in` DNS records and Titan email).
- A **MongoDB Atlas** login, and the database connection string.
- A **credit or debit card** for Oracle's identity check. Oracle does not charge for Always Free resources, but it may place a small temporary hold.
- Your **SSH key** (or create one in step 2).
- The `.env.local` values from your AWS server. Copy them somewhere safe before you start:

  ```bash
  ssh -i ~/path/to/aws-key.pem ubuntu@<aws-public-ip> "sudo cat /var/www/billsr/backend/.env.local" > ~/billsr-env-backup.txt
  ```

  Keep this file private. It contains your secrets.

---

## 1. Create an Oracle Cloud account

1. Go to **cloud.oracle.com** and click **Start for free**.
2. Fill in the details and verify your email and card.
3. Choose a **home region** close to your users (for example `India South (Hyderabad)` or `India West (Mumbai)`). **The home region cannot be changed later.**
4. Wait for the account activation email. This can take a few minutes.

---

## 2. Create the VM (Always Free)

In the Oracle console:

1. Open the menu **☰ → Compute → Instances → Create instance**.
2. **Name:** `billsr`.
3. **Image:** click **Change image → Canonical Ubuntu 24.04** (choose the Minimal or Standard image).
4. **Shape:** click **Change shape → Ampere → VM.Standard.A1.Flex**.
   - Set **OCPUs** to `2` and **Memory** to `12 GB`.
   - Always Free allows up to 4 OCPUs and 24 GB of RAM in total across all A1 instances.
5. **Networking:** keep the default VCN. Make sure **Assign a public IPv4 address** is checked.
6. **SSH keys:** choose **Generate a key pair** and download both the private key and the public key, or **Paste public key** if you have one.
7. **Boot volume:** keep the default (up to 200 GB total is free). `50 GB` is enough.
8. Click **Create**.

If you see **"Out of host capacity"**, try again later, or choose a different availability domain (**Edit → Placement**). This is a common, temporary error in popular regions.

When the state is **RUNNING**, copy the **Public IP address** from the instance page. That is `<oracle-public-ip>`.

---

## 3. Open the ports (two places)

Oracle blocks ports in two layers. Both must allow ports 80 and 443.

### 3a. VCN security list (Oracle console)

1. Open **☰ → Networking → Virtual Cloud Networks → (your VCN) → Security → Default Security List**.
2. Click **Add Ingress Rules** and add:

| Source CIDR | Protocol | Destination port | Description |
| :--- | :--- | :--- | :--- |
| `0.0.0.0/0` | TCP | `80` | HTTP |
| `0.0.0.0/0` | TCP | `443` | HTTPS |
| `<your-home-ip>/32` | TCP | `22` | SSH (your IP only) |

Find your home IP at any "what is my IP" site. The default list already allows port 22 from anywhere. Restrict it to your IP if you can.

### 3b. The VM's firewall (done on the server in step 4)

Ubuntu images on Oracle come with iptables rules that block everything except SSH. You must open 80 and 443 on the VM too. This is in step 4.

---

## 4. Connect and open the VM's firewall

From your computer:

```bash
chmod 400 ~/path/to/your-private-key
ssh -i ~/path/to/your-private-key ubuntu@<oracle-public-ip>
```

On the VM, open ports 80 and 443 **above** the Oracle `REJECT` rule. A rule placed below `REJECT` is never reached, so the ports stay blocked. The command finds the `REJECT` line number for you, then saves the rules so they survive a reboot:

```bash
REJECT_LINE=$(sudo iptables -L INPUT -n --line-numbers | awk '/REJECT/{print $1; exit}')
sudo iptables -I INPUT "$REJECT_LINE" -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT "$REJECT_LINE" -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo apt install -y iptables-persistent netfilter-persistent
sudo netfilter-persistent save
```

If you already ran an older version of this step, remove the duplicate rules that sit below `REJECT` before you save:

```bash
sudo iptables -L INPUT -n --line-numbers
```

Delete the duplicate `dpt:80` and `dpt:443` lines below `REJECT` by number, highest number first, for example `sudo iptables -D INPUT 7`.

Check the rules:

```bash
sudo iptables -L INPUT -n --line-numbers | head -15
```

The lines for `dpt:80` and `dpt:443` must appear **above** the final `REJECT` line.

---

## 5. Install Node.js, Nginx, PM2

Node.js 22 has ARM builds, so the same commands work on the A1 VM:

```bash
sudo apt update && sudo apt upgrade -y
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs nginx git
sudo npm install -g pm2
node -v
```

`node -v` should print `v22.x`.

---

## 6. Clone and build Billsr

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

## 7. Allow the VM through MongoDB Atlas

Atlas only accepts connections from IP addresses you allow.

1. In Atlas, open **Security → Network Access → Add IP Address**.
2. Enter `<oracle-public-ip>/32` and add a comment such as `billsr Oracle VM`.
3. Click **Confirm**.

Remove the old AWS IP from this list once the migration is finished.

---

## 8. Create the backend environment file

Generate three secrets, run this on the VM (run it three times, one value each for `JWT_SECRET`, `JWT_REFRESH_SECRET`, `OTP_SECRET`):

```bash
openssl rand -hex 64
```

Create the file:

```bash
cd /var/www/billsr/backend
sudo nano .env.local
```

Paste the values from your AWS backup (`~/billsr-env-backup.txt`). Change only these, which are new for this server:

```env
PORT=3000
NODE_ENV=production
CLIENT_URL=https://billsr.neo-soft.in

MONGODB_URI=mongodb+srv://<user>:<password>@<cluster>.mongodb.net/billsr
MONGODB_DB=billsr

JWT_SECRET=<new value from openssl>
JWT_REFRESH_SECRET=<new value from openssl>
OTP_SECRET=<new value from openssl>
```

Keep the **Email OTP** block exactly as it was on AWS (GoDaddy Titan):

```env
SMTP_HOST=smtpout.secureserver.net
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=noreply@yourdomain.com
SMTP_PASS=<your Titan password>
SMTP_FROM="Billsr <noreply@yourdomain.com>"
OTP_TTL_SECONDS=300
OTP_DEV_LOG=false
```

Keep the S3 block too if you still use AWS S3 for uploads. The server only needs outbound internet for it. To move uploads to Cloudflare R2 (free), see step 16.

Save with `Ctrl+O`, `Enter`, then exit with `Ctrl+X`.

**Note on new JWT and OTP secrets:** if you generate new `JWT_SECRET` and `OTP_SECRET` values, every user is logged out once and any pending OTP codes become invalid. That is expected. Keep the old values if you want users to stay logged in.

---

## 9. Test the outbound email connection

Oracle may restrict some outbound ports. Check that port 465 works:

```bash
timeout 8 bash -c '</dev/tcp/smtpout.secureserver.net/465' && echo "SMTP 465 open" || echo "SMTP 465 blocked"
```

If it says `blocked`, open a support ticket with Oracle to unblock outbound SMTP for your account. Port 25 is blocked by default, but the Titan setup uses 465.

---

## 10. Start the backend with PM2

```bash
cd /var/www/billsr/backend
pm2 start server.js --name billsr-api
pm2 save
pm2 startup
```

`pm2 startup` prints a `sudo env PATH=...` command. Copy it, run it, and it makes the API start again after a reboot.

Check the API:

```bash
curl http://127.0.0.1:3000/health
pm2 logs billsr-api --lines 30
```

If the logs show a secret error or a Mongo connection error, fix `.env.local` first:

```bash
sudo nano /var/www/billsr/backend/.env.local
pm2 restart billsr-api
```

### Redeploy after an update

Updating to the release that adds agent phone approval? Agents can still sign in on the website for now. If that is switched off, do this **before** that deploy:

1. Ask every agent to open the web app with a network connection and check that no collection is waiting to upload or marked **Failed**. Both exist only in that browser and cannot be uploaded afterwards. For failed ones, the agent taps **Failed**, notes down the details shown before confirming, and records each one where money really changed hands, deposit or withdrawal, again before you deploy. Tell the bank about any that still fail.
2. Give each agent the Billsr Agent Android app.

After the deploy, each agent signs in on the phone once, and their bank approves the phone on the Agents screen.

Run these on the VM every time you ship new code:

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

If you put Cloudflare in front of Nginx, add `TRUST_PROXY_HOPS=2` to `backend/.env.local` (default is `1`, Nginx only), then run `pm2 restart billsr-api`. Without it, every user shares one login limit.

With `TRUST_PROXY_HOPS=2`, ports 80 and 443 must accept **only Cloudflare**. Otherwise a visitor who connects straight to the server can fake their IP address and get around the per-IP login limits. In the security list (step 3a) and in iptables (step 4), replace the `0.0.0.0/0` rules for both ports with one rule for each range published at <https://www.cloudflare.com/ips-v4>.

---

## 11. Configure Nginx (with live-update support)

```bash
sudo nano /etc/nginx/sites-available/billsr
```

Paste this configuration, then save and exit:

```nginx
server {
    listen 80;
    server_name billsr.neo-soft.in;

    root /var/www/billsr/frontend/dist;
    index index.html;

    client_max_body_size 10M;

    location /api/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # Live updates (Socket.IO)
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

    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

Enable it and reload:

```bash
sudo ln -s /etc/nginx/sites-available/billsr /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
```

---

## 12. Point the domain to Oracle (GoDaddy DNS)

Do this **after** the VM is running and nginx is configured.

1. Log in to **GoDaddy → My Products → neo-soft.in → DNS**.
2. Find the **A record** whose name is `billsr`.
3. Edit it and set **Value** to `<oracle-public-ip>`.
4. Save.

**Do not change any other records.** In particular:

- Leave the **MX**, **TXT (SPF/DKIM)** and **CNAME** records alone. Email OTP and the Titan mailbox depend on them.
- Leave the root domain's records alone if other services use them.

To cut over with little downtime, lower the TTL on the `billsr` A record to `600` a day before you start. Then wait for the TTL to expire.

Check from your computer that the domain points at Oracle:

```bash
dig +short billsr.neo-soft.in
```

It should print `<oracle-public-ip>`. Wait a few minutes if it still shows the AWS IP.

---

## 13. Enable HTTPS (Let's Encrypt)

Only run this after `dig` shows the Oracle IP.

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d billsr.neo-soft.in
sudo certbot renew --dry-run
```

Certbot updates the nginx config for HTTPS and sets up automatic renewal.

---

## 14. Verify the migration

From your own computer:

```bash
# Site and API through the new server (expect 401)
curl -s -o /dev/null -w "%{http_code}\n" https://billsr.neo-soft.in/api/auth/me

# Live-update handshake (expect output starting with 0{)
curl -s "https://billsr.neo-soft.in/socket.io/?EIO=4&transport=polling" | head -c 60; echo

# Port 3000 must not be reachable from outside (expect no connection)
curl -s -m 8 -o /dev/null -w "%{http_code}\n" http://<oracle-public-ip>:3000/health
```

Then test in the browser:

1. **Login with OTP:** log in or reset a password. Confirm the email code arrives through Titan.
2. **Live updates:** log in on two windows. Record a collection in one; the bank homepage in the other should update without a reload.
3. **Images:** upload a customer photo, if you use S3.

Keep the AWS server running for a few days as a fallback. Stop it only after the new one has worked for a while.

---

## 15. Keep the Oracle VM from being reclaimed

Oracle can reclaim Always Free compute instances that stay idle. Oracle's rule looks at utilization over a rolling window (currently **7 days**) and checks CPU, network and memory. If all three stay below Oracle's threshold (about **20%** at the 95th percentile, per Oracle's docs), the instance can be reclaimed. **Check Oracle's current documentation for the exact numbers**, because they can change.

The safe way to avoid this is to keep the VM doing real work, and to watch its metrics:

### 15a. Check the metrics every week

1. Open **☰ → Compute → Instances → billsr → Metrics** (or **Monitoring**).
2. Look at **CPU utilization**, **Network bytes in/out** and **Memory utilization** for the last 7 days.
3. If the numbers are very low, the app has little traffic. See 15c.

### 15b. Keep real workloads on the VM

- Run the production app. Daily use by agents and bank staff counts as work.
- Keep **PM2** running (`pm2 save` and `pm2 startup` are already in step 10). The API should never stop.
- Do not stop, shut down or terminate the instance unless you are migrating.

### 15c. What not to do

- **Do not run fake load** (for example a loop that burns CPU or sends traffic only to look busy). Oracle's terms are about real use, and this can get the account flagged or suspended.
- **Do not create extra instances** just to show activity.

### 15d. If usage is very low

- Accept that the VM may be reclaimed, and keep the code and config safe (below), so you can rebuild in under an hour.
- Or add a second always-on service that is genuinely useful, and monitor it.
- Check Oracle's current docs about upgrading to a **Pay As You Go** account. It may change reclaim behaviour. **I have not verified the current rules for this, so check before relying on it.**

### 15e. Protect your data if the VM is reclaimed

Losing the VM does not lose the **database** (it is on Atlas) or the **code** (it is on GitHub). Keep these safe:

- Your `.env.local` backup (step 0), stored offline.
- Your Nginx config and the DNS records (copy them to a private note).
- Optional: a **boot volume backup**. In the console, open **Block Storage → Boot Volume Backups**, create a backup, and schedule it if available in the Always Free allowance.

If the VM is reclaimed, you can start a new one and repeat steps 2 to 14 in about an hour. Update the `A` record (step 12) with the new IP.

---

## 16. Image uploads: keep AWS S3 or move to Cloudflare R2

Billsr stores customer, shop and agent photos in an S3 bucket. The app saves only the object key (for example `customer_photo/<uuid>.jpg`) in MongoDB, and it reads photos through short-lived signed URLs. Any S3-compatible bucket works, but the bucket must exist and the server must have a key that can read and write it.

Choose one:

| Option | Cost | Code change | Notes |
| :--- | :--- | :--- | :--- |
| **A. Keep AWS S3** | Free for 12 months on a new AWS account, then paid per GB | None | Nothing to change. Watch the AWS bill. |
| **B. Cloudflare R2** | Free up to 10 GB storage, with no charge for downloads | One line in `backend/utils/s3.js` | S3-compatible. Needs a payment method on the Cloudflare account, but usage inside the free limits is not charged. |

Check current free limits on each provider's pricing page before you rely on them.

### 16a. Option A: keep AWS S3

Nothing changes. Keep the `AWS_*` values in `.env.local` from step 8, and check the bucket's size and the AWS billing page monthly.

### 16b. Option B: move to Cloudflare R2

**Step 1: create the bucket.**

1. Log in to the **Cloudflare dashboard** (dash.cloudflare.com).
2. Open **R2 Object Storage** (it may be called **R2** in the sidebar) and click **Create bucket**.
3. **Bucket name:** `billsr-images`. **Location:** leave it as automatic.
4. Click **Create bucket**.

**Step 2: create an API token for the server.**

1. In R2, click **Manage R2 API Tokens → Create API token**.
2. **Permissions:** **Object Read & Write**.
3. **Specify bucket:** choose `billsr-images` only, so the token cannot touch other buckets.
4. Click **Create API Token**.
5. Copy these three values now. The secret is shown only once:
   - **Access Key ID**
   - **Secret Access Key**
   - **Endpoint** in the form `https://<account-id>.r2.cloudflarestorage.com`. Your account ID is shown in the R2 overview.

**Step 3: add the endpoint setting to the code.** R2 needs the SDK to use a custom endpoint. `backend/utils/s3.js` does not have this setting yet. Add one line to `getClient()`:

```js
client = new S3Client({
  region: process.env.AWS_REGION,
  endpoint: process.env.AWS_ENDPOINT || undefined,   // new line: R2 endpoint, unset for AWS
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
})
```

If `AWS_ENDPOINT` is not set, the value is `undefined` and the SDK uses AWS as before. So this change is safe for both options.

This change must be on `main` before the server can pull it. Commit it on a branch, open a PR, merge it, and then run `git pull` on the VM (see "Redeploy after an update" in section 10).

**Step 4: update `.env.local` on the VM.**

```bash
cd /var/www/billsr/backend
sudo nano .env.local
```

Replace the `AWS_*` block with these values, using your Cloudflare values:

```env
AWS_REGION=auto
AWS_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
AWS_BUCKET_NAME=billsr-images
AWS_ACCESS_KEY_ID=<R2 Access Key ID>
AWS_SECRET_ACCESS_KEY=<R2 Secret Access Key>
```

R2 requires the region to be `auto`. Save with `Ctrl+O`, `Enter`, then exit with `Ctrl+X`. Then restart the API:

```bash
pm2 restart billsr-api
```

**Step 5: move existing photos (only if you already have images in AWS S3).** Stored keys are the same in both buckets, so existing photos work after the copy. Use `rclone`, which copies between S3-compatible services.

```bash
sudo apt install -y rclone
mkdir -p ~/.config/rclone
nano ~/.config/rclone/rclone.conf
```

Paste the two remotes, replacing the placeholders. Keep the file private:

```ini
[aws]
type = s3
provider = AWS
access_key_id = <AWS access key ID>
secret_access_key = <AWS secret access key>
region = ap-south-1

[r2]
type = s3
provider = Cloudflare
access_key_id = <R2 Access Key ID>
secret_access_key = <R2 Secret Access Key>
endpoint = https://<account-id>.r2.cloudflarestorage.com
acl = private
```

```bash
chmod 600 ~/.config/rclone/rclone.conf
rclone copy aws:<aws-bucket-name> r2:billsr-images --progress
rclone check aws:<aws-bucket-name> r2:billsr-images --one-way
```

`rclone check` should report no differences. If it reports missing files, run the `copy` command again.

Use an AWS key that can only read the old bucket. Delete it after the copy.

**Step 6: test an upload.**

1. Log in as an agent or bank user at `https://billsr.neo-soft.in`.
2. Upload a customer or shop photo.
3. In the Cloudflare dashboard, open the `billsr-images` bucket. The new object should appear with a key such as `customer_photo/<uuid>.jpg`.
4. Reload the page. The photo should display. This confirms that signed URLs work with R2.

**Step 7: clean up after the move.**

- Delete the AWS keys from `.env.local` once you no longer need them, and remove the old AWS IAM user or key.
- After you are sure R2 works, empty and delete the old S3 bucket to stop storage charges.

**Troubleshooting for R2**

| Symptom | Fix |
| :--- | :--- |
| `SignatureDoesNotMatch` on upload | `AWS_REGION` must be exactly `auto`. |
| `AccessDenied` | The token must have **Object Read & Write** on the `billsr-images` bucket. |
| Upload works, photo does not show | Check that `AWS_ENDPOINT` has no trailing slash and the bucket name matches. |
| `rclone check` reports differences | Run the `copy` command again, then `check` again. |
| Photo upload fails right after the code change | The server is still running the old code. Run `git pull` and `pm2 restart billsr-api`. |

---

## Troubleshooting

| Symptom | Likely cause and fix |
| :--- | :--- |
| `Out of host capacity` when creating the VM | Try another availability domain, or try again later. |
| Site times out from the browser | The VM's iptables block port 80/443 (step 4), or the VCN security list is missing the rule (step 3a). |
| `curl` works on the VM but not from outside | Same as above: check both firewall layers. |
| Backend exits on start with a secret error | A secret is missing from `backend/.env.local` (step 8). |
| `MongoServerSelectionError` in PM2 logs | The VM's IP is not allowed in Atlas Network Access (step 7). |
| OTP email never arrives | Outbound port 465 blocked (step 9), wrong Titan password, or Titan sending limits. |
| Live updates don't work | The `/socket.io/` block is missing from nginx (step 11). |
| `dig` still shows the AWS IP | DNS change not propagated yet, or TTL still high (step 12). |
| Certbot fails | DNS does not yet point at the Oracle IP, or port 80 is blocked (step 4). |

---

## Daily database backup

The free Atlas tier (M0) takes no backups. Set this up before real money is recorded.

1. Install [MongoDB Database Tools](https://www.mongodb.com/try/download/database-tools) on the server (pick the build for its operating system and processor). This gives you `mongodump` and `mongorestore`.
2. Open the schedule with `crontab -e` and add this line. It runs every night at 01:00 server time, keeps 30 days, and only your user can read the files. (`%` must be written as `\%` in a schedule.)

```
0 1 * * * umask 077; mkdir -p ~/db-backups && mongodump --uri="$(grep '^MONGODB_URI=' /var/www/billsr/backend/.env.local | cut -d= -f2-)" --gzip --archive=$HOME/db-backups/billsr-$(date +\%F).gz && find ~/db-backups -name '*.gz' -mtime +30 -delete
```

3. Copy the files off the server regularly (a lost server takes its backups with it). From your own computer:

```bash
scp -r ubuntu@<server-ip>:db-backups ./billsr-db-backups
```

4. Test a restore once, into a separate database so live data is not touched:

```bash
mongorestore --uri="<connection string>" --gzip --archive=billsr-<date>.gz --nsFrom='billsr.*' --nsTo='billsr_restore_test.*'
```

Check the record counts in `billsr_restore_test`, then delete that database in Atlas.

