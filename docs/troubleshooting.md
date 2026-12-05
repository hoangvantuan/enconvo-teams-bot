# Troubleshooting

Start with two things:

1. Check the status: `curl -s -X POST http://localhost:54535/api/teams_bot/status -H 'Content-Type: application/json' -d '{}'`.
2. Read the log: `tail -50 ~/.cache/enconvo/logs/teams_bot.log`.

| Symptom | Common cause | Fix |
|---|---|---|
| Start reports `Microsoft sign-in for the bot failed` | Wrong or expired App Secret, or wrong Tenant ID | Create a new secret in Entra ID, update Settings, run Start again |
| Start reports `Port … is already in use` | Another program (e.g. Hermes) holds the port | Stop that program, or change Port and point the tunnel at the new one |
| `publicCheck.reachable: false` with "another bot instance" | Public URL reaches an old process or another computer | Check where the tunnel or proxy points; stop the bot on the other computer |
| No reply in Teams and no new log lines | Wrong messaging endpoint on Azure, or the tunnel is not running | Open `<Public URL>/healthz` from outside; compare the endpoint on Azure with the line Start prints |
| Log says `Rejected a request without a valid Bot Framework token` | The request did not come from Microsoft, or the App ID in Settings differs from the bot's | Check the App ID. If you only see stray requests, ignore them: the bot blocked them correctly |
| The bot replies "This bot does not allow you yet…" | The sender is not in Allowed users | Add the ID shown to Allowed users and run Start again |
| No reply in a group or channel | The message has no @mention, or the sender is not allowed (the bot stays silent in groups) | @mention the bot; check Allowed users; look for `Refused` in the log |
| The bot replies "⚠️ Could not call the agent…" | The agent is paused, deleted, or has no model set | Run `/agents` to see which agents work; check the agent in Enconvo |
| The bot does not come back after Enconvo restarts | The startup hook failed | Look for `Starting the Teams bot at launch failed` in the log, then run Start by hand |
| `tunnel.state: retrying` | SSH to the server fails: no key, wrong host, or the server port is busy | Run `ssh -N -R localhost:3978:127.0.0.1:3978 <host>` to see the exact error |
