# Hush 2

A private chat app: messages, voice and video calls, posts and 24-hour stories. It installs from the browser like an app (PWA).

- `server/` Node, Socket.IO and MongoDB
- `web/` the app (React)
- `deploy/` installer for an Oracle Cloud Ubuntu server, without Docker

## Put it on Oracle

1. **Gmail:** turn on 2-step verification, then create an app password at https://myaccount.google.com/apppasswords.
2. **Oracle website, Create instance:** Ubuntu 24.04, shape `VM.Standard.A1.Flex` with 2 OCPUs and 12 GB, public IPv4 address. Save the private key.
3. **Oracle website, the subnet's Security List, Add Ingress Rules** (source `0.0.0.0/0`): TCP `80,443,3478`, UDP `443,3478` and UDP `49160-49200`.
4. **Address:** create a name at duckdns.org and set it to the server's public IP.
5. **MongoDB Atlas:** take a backup, and add the server's IP under Network Access.
6. **Render:** copy the environment values, then suspend the old service. Anything sent on the old app after the next step is not moved.
7. Open **Cloud Shell** on the Oracle website, upload your key, and run:

   ```
   chmod 600 your-key.key
   ssh -i your-key.key ubuntu@SERVER_IP
   sudo git clone -b hush-2 https://github.com/charanachanta2/Whisper-Backend.git /opt/hush
   sudo bash /opt/hush/deploy/install.sh
   ```

   The installer asks for each value. On first start it copies the old accounts, chats, posts and follows into the new layout (the old data is only read), and emails the admin link to `ADMIN_EMAIL`.

Afterwards: `sudo hush update`, `sudo hush logs`, `sudo hush admin-link`, `sudo hush settings`.

To go back to version 1, run `sudo systemctl stop hush` and resume the Render service.

## Try it on your own computer

Needs Node 22 and a MongoDB address. Use a test database, not the live one.

```
cd server
npm install
copy .env.example .env      (then fill it in)
cd ../web
npm install
npx vite build --outDir ../server/public --emptyOutDir
cd ../server
npm start
```

Open http://localhost:3000.

## Good to know

- Run only one copy of the server. It keeps people and chats in memory.
- Without R2, photos and videos are on the server's disk in `/var/lib/hush`. Back that folder up.
- The glow levels are in `web/src/ui.jsx` (`TIERS`).
