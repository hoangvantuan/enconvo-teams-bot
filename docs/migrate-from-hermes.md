# Moving from Hermes Agent to this plugin

Use this when a Teams bot runs through the Hermes Agent gateway (`platforms.teams` in `~/.hermes/config.yaml`) and you want the Enconvo plugin to receive its messages instead, without changing anything in Azure.

## Take the bot's details from Hermes

| Hermes (`~/.hermes/.env`) | Plugin Settings |
|---|---|
| `TEAMS_CLIENT_ID` | App ID |
| `TEAMS_CLIENT_SECRET` | App Secret |
| `TEAMS_TENANT_ID` | Tenant ID |
| `TEAMS_ALLOWED_USERS` | Allowed users |
| `TEAMS_REQUIRE_MENTION` | Require @mention in groups and channels |

## Steps (plugin on the same computer as Hermes)

1. Install the plugin and fill in Settings. For a trial run, set **Port** to something other than `3978` (e.g. `3979`), since Hermes holds port 3978. Run **Start Teams Bot** to check the App Secret.
2. Back up the Hermes config: `cp ~/.hermes/config.yaml ~/.hermes/config.yaml.bak`.
3. In `~/.hermes/config.yaml`, set `platforms.teams.enabled: false`.
4. Restart the gateway: `systemctl --user restart hermes-gateway`. Check the port is free: `ss -ltnp | grep 3978` prints nothing.
5. Set the plugin's **Port** back to `3978` and run **Start Teams Bot** again.
6. Message the bot in Teams.
7. Optional, recommended: update the Teams app package so the bot can read every group chat message. The old Hermes package may have only the channel permission. Build a new package with the **same App ID** and an `--app-version` higher than the installed one, upload it as an **Update**, then remove and re-add the bot in each group chat ([azure-setup.md §5](azure-setup.md#5-install-the-bot-in-teams)).

A tunnel or proxy pointing at `localhost:3978` stays as it is, and the messaging endpoint on Azure does not change.

## Going back to Hermes

1. Run **Stop Teams Bot**.
2. Restore the backup: `cp ~/.hermes/config.yaml.bak ~/.hermes/config.yaml`.
3. Run `systemctl --user restart hermes-gateway`.
