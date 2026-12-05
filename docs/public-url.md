# Public address (Public URL)

Teams sends every message to the **messaging endpoint** set on the Azure Bot, e.g. `https://bot.example.com/api/messages`. Microsoft requires this address to be HTTPS and reachable from the internet.

The plugin **hard-codes no address**:

- The plugin only listens on this computer, at **Listen address:Port** (default `127.0.0.1:3978`).
- You choose how to expose that port to the internet and enter the address in **Public URL**.
- **Start Teams Bot** prints the messaging endpoint to set on the Azure Bot. It also calls `GET <Public URL>/healthz` and compares the instance ID, to tell whether the address reaches **the bot that is running**. If the address leads to another bot (an old process or another computer), the command reports an error.

There are three common ways. Pick one:

## Option 1: Cloudflare Tunnel (recommended)

No port to open on the router, and HTTPS comes built in.

```sh
cloudflared tunnel login
cloudflared tunnel create enconvo-teams-bot
cloudflared tunnel route dns enconvo-teams-bot bot.example.com
cloudflared tunnel run --url http://127.0.0.1:3978 enconvo-teams-bot
```

If the tunnel is managed on the Cloudflare dashboard (Zero Trust → Networks → Tunnels), add a **Public hostname** pointing to the service `http://localhost:3978`.

Public URL: `https://bot.example.com`

## Option 2: An existing reverse proxy (Nginx, Caddy, Nginx Proxy Manager…)

Point an HTTPS domain at `http://<computer running Enconvo>:3978`. If the proxy runs on another computer, set **Listen address** to the LAN address of the computer running Enconvo, or `0.0.0.0` (every network of the computer). Do this only on a network you trust. The plugin still verifies Microsoft's signature on every request.

## Option 3: Reverse SSH to a server that already has an address

Use this when the computer running Enconvo (a Mac, say) cannot accept incoming connections but can SSH to a server that already has a public address. On that server, the public address points to `localhost:3978`.

1. Check that `ssh <host>` works without a password prompt: use an SSH key set up in `~/.ssh/config`.
2. In Settings, set **Reverse SSH host** = `<host>` and **Server port** = the port on the server (default `3978`).
3. Run **Start Teams Bot**. The plugin keeps `ssh -N -R localhost:<Server port>:127.0.0.1:<Port> <host>` running. When the SSH connection drops, the plugin reconnects, waiting 5 to 60 seconds between attempts.

The tunnel's state is in the `tunnel` field of the `teams_bot/status` route.

## Several computers, or moving to another one

- **Each Azure Bot has only one messaging endpoint.** So one bot can run on only one computer at a time.
- **Moving to another computer:**
  1. Install the plugin on the new computer and fill in Settings.
  2. Expose the new computer's port to the internet.
  3. Set the new Public URL, run **Start Teams Bot**, and update the messaging endpoint on the Azure Bot to the address it prints.
  4. Run **Stop Teams Bot** on the old computer.

  If you keep the same domain and only point the tunnel or proxy at the new computer, Azure needs no change.
- **Two computers side by side** (e.g. a personal bot and a team bot): create two Azure Bots. Each has its own App ID, Public URL and Teams app package. Teams shows two different bots.
