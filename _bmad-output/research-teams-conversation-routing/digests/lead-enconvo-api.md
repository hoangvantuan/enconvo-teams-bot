# Lead digest: Enconvo Projects and IM channels (Q6, Q7) — accessed 2026-12-04, Enconvo chat_with_ai 1.4.543

Sources: Enconvo Local API api_schema (live), docs.enconvo.ai pages read via user_guide/docs/read (source: live), im_channels skill v0.0.249.

Q6 Projects:
- api_schema lists `chat_with_ai/project`, `chat_with_ai/project_chat`, `chat_with_ai/hub` only as "Router for ..." with no parameters; their sub-routes (project/here, hub_of, members, project_chat/turn, hub/message, ...) exist as bundled files in ~/.config/enconvo/extension/chat_with_ai/ but are not listed by api_schema -> undocumented, no public contract.
- `agent/call/index`: "a new chat starts in the caller's Project"; `projectId` param only "With handoff"; handoff "The call doesn't wait"; `sessionId` continues "A chat with the agent ... from an earlier call's answer"; `interrupt` "Only for a chat this agent's call started".
- `agent/call/answer`: "Only the caller ... whose call started or last continued the chat answers its questions; approvals always go to the user."
- `agent/session/list`: running sessions "with each one's title, agent, Project and parent chat". `agent/session/new` has no projectId param.
- `chat_with_ai/agenda/item` capture: items take `projectId` ("The Project it belongs to"); `start`: "here" or "new" (a chat of its own); an item the person writes in a Project with members starts per Settings; agent-written items wait not started. `chat_with_ai/agenda/list` scope = a Project's id.
- `agent/team/change` and `agent/team/plan` take `hubId` (the Project's Board); refused outside the Lead chat and outside a user-started turn.
- docs ai/projects "Add an idea": "Give an Automation the Add to Ideas action, and each GitHub issue, Discord or Telegram message, email, or webhook it hears becomes an idea on the Project's board."
- docs ai/projects: a Project groups chats around one folder; tabs Chat (chat with its lead), Board, Team & settings; archived Project's chats "can't take messages until you restore it".
- docs advanced/cli-local-api: routes at http://localhost:54535/api/<extension>/<route>; "route parameters can change as extensions evolve".
- No public route found that lists Projects with their ids (searched api_schema prefixes chat_with_ai, search/project, agent/session, agent/team; docs search "Local API list projects projectId").

Q7 im_channels:
- skill/doc: "Each channel is a bot bound to one Agent"; binding key `bound_agent` (`<extension>|<command>`); no Project field in any im_channels route.
- docs integrations/messaging "Sessions and replies": "Each incoming conversation gets its own chat session with the bound Agent"; `/new`, `/stop` commands; "Changing the bound Agent restarts the channel".
- skill: incoming messages in an active conversation use Steer; idle -> normal turn.
- Access: `pairing` (default) or `open`.
