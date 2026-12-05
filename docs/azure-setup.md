# Create the Azure Bot and install it in Teams

Do this once per bot. It takes about 15–20 minutes if your account may create Azure resources. If your company blocks uploading custom apps to Teams, add the time an admin needs to approve it.

> Already have a bot (for example one used with Hermes Agent)? Reuse its App ID, App Secret and Tenant ID and skip to [step 4](#4-set-the-messaging-endpoint).

## 1. Register an app in Microsoft Entra ID

1. Open the [Azure Portal](https://portal.azure.com) and go to **Microsoft Entra ID → App registrations → New registration**.
2. Give it a name, e.g. `enconvo-teams-bot`. Under **Supported account types**, choose **Single tenant** (your organization only).
3. Click **Register**. Write down:
   - **Application (client) ID**: this is the **App ID**.
   - **Directory (tenant) ID**: this is the **Tenant ID**.
4. Go to **Certificates & secrets → New client secret**, choose an expiry and click **Add**. Copy the **Value** column right away: this is the **App Secret**, and it is shown only once.

> Note the secret's expiry date. When the secret expires, the bot can no longer send answers, and **Start Teams Bot** reports a Microsoft sign-in error.

## 2. Create the Azure Bot

1. In the Azure Portal, choose **Create a resource**, search for **Azure Bot** and click **Create**.
2. Fill in the **Bot handle** (a unique name) and pick a Subscription and Resource group. Under **Pricing tier**, choose **F0 (Free)**; the free tier is enough for Teams messages.
3. Under **Type of App**, choose **Single Tenant**. Under **Creation type**, choose **Use existing app registration** and fill in the App ID and Tenant ID from step 1.
4. Click **Review + create → Create**.

## 3. Turn on the Microsoft Teams channel

Open the new Azure Bot. Go to **Channels → Microsoft Teams**, accept the terms and click **Apply**.

## 4. Set the messaging endpoint

1. Prepare a public HTTPS address that reaches the bot ([public-url.md](public-url.md)).
2. In the Azure Bot, go to **Configuration → Messaging endpoint** and enter:

   ```
   https://<public address>/api/messages
   ```

3. Click **Apply**.

Once **Public URL** is filled in the plugin's Settings, **Start Teams Bot** prints this exact address and tells you whether it reaches the bot that is running.

## 5. Install the bot in Teams

The Teams app package is a zip file with `manifest.json` and two icons. It **contains no secrets**: only the App ID (a public identifier), the bot's name, the developer's name and the list of permissions. The App Secret lives only in the plugin's Settings. Each Azure Bot needs its own package, since the package is tied to the App ID; the repo holds only the template (`teams-app/`) and the command that builds a package, never anyone's package.

1. Build the package from the repo folder:

   ```sh
   npm install
   npm run teams-app -- --app-id <App ID> --name "Echo" --developer "Company name"
   ```

   | Option | Meaning |
   |---|---|
   | `--app-id` | The Azure Bot's App ID (required). Also the Teams app's ID |
   | `--name` | The bot's name in Teams |
   | `--developer` | The developer's or company's name |
   | `--app-version` | Package version. Defaults to the plugin version. Teams accepts an update only when this number is **higher** than the installed one |
   | `--no-rsc` | Do not request RSC permissions (see below) |

   The command writes `teams-app-Echo.zip`.

   By default the package requests two **RSC** permissions (resource-specific consent: permission to read every message in the places the bot is in, only there, not across the company). With RSC the bot receives and uses messages that do not @mention it too ([conversations.md](conversations.md)). A permission declared in the package takes effect only where the app is **reinstalled** after the package has it and the owner consents:

   | Permission | Lets the bot read every message in |
   |---|---|
   | `ChannelMessage.Read.Group` | Channels of teams the bot is in |
   | `ChatMessage.Read.Chat` | Group chats the bot is in |

   Where a permission is missing, the bot receives only messages that @mention it. The same holds where the package has the permission but the app has not been reinstalled: Teams still sends only @mentions, and reading through Graph is refused (the line **Reads every message: no** in `/status`). Reinstall, or remove the bot and add it again and consent, and Teams sends every group chat message. Backfill through Microsoft Graph on @mention and in the background stays, to cover messages sent while the computer was off or asleep, while the tunnel was down, and before the bot was installed.
2. Upload the package to Teams:
   - **First time:** **Apps → Manage your apps → Upload an app → Upload a custom app**, then pick the zip file.
   - **Update** (same App ID, e.g. to add permissions): **Apps → Manage your apps**, find the bot, choose **Update** and upload the new package. Remember to set `--app-version` higher than the installed one.
   - No upload button means your company blocks custom apps. Ask an admin to upload the package under **Teams Admin Center → Teams apps → Manage apps → Upload new app**. This also lists the bot under **Built for your org** for the whole company, so nobody has to upload the file themselves.
3. Add the bot where you need it: open the bot for a 1:1 chat, or add it to a group chat or team. When you add it, Teams asks for consent to read messages (RSC): accept.
   - **Bot added before the package had RSC permissions** (or before a new permission was added): that place has not granted the permission, so it receives only @mentions. Remove the bot from the group chat or team and add it again — this is also the step that makes Teams send every group chat message.
   - RSC also depends on organization settings; group chats and teams have separate settings. If a channel reads every message but a group chat does not (or the other way round) although the package has both permissions, ask an admin to allow RSC consent for that kind.
4. Check: in a group chat or channel, type `@Bot /status`. The line **Reads every message: yes** means the RSC permission is granted there — the condition Microsoft states for Teams to send every message; confirm the delivery itself in the archive ([conversations.md](conversations.md#check-whether-a-group-receives-every-message)). **no** with a reason means it is not: redo step 3 or ask an admin. This line needs **Tenant ID** in Settings.

**Using the package from Hermes Agent:** the Hermes package may have only `ChannelMessage.Read.Group`. Build a new package with the command above and the same App ID, upload it as an **Update** as in step 2, then follow step 3.

## 6. Find user IDs for Allowed users

Two ways:

- Message the bot 1:1. If you are not allowed yet, the bot sends back your ID. Copy it into **Allowed users** and run **Start Teams Bot** again.
- Go to **Microsoft Entra ID → Users**, pick the user and copy the **Object ID**.
