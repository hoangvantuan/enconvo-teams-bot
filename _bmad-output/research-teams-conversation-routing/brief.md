# Brief

Commit: 58db4a4c864b2ca87fc9768f17fde6a18679ba81 (short: 58db4a4)
File budget per question: 15. History budget: 10 commits. Validation: normal.
Leave out of every search: `_bmad/`, `_bmad-output/`, `.claude/`, `.agents/`.

## Questions

1. (how) How does an incoming Microsoft Teams message (1:1 chat, group chat, channel thread) travel from receipt to the call of an Enconvo agent, and how is the agent that answers chosen?
2. (how) How is a Teams conversation mapped to an Enconvo chat session, so that continuity and history carry across messages?
3. (where) Where does the plugin keep per-conversation state and settings (SQLite store, globalThis, plugin preferences), and with what schema?
4. (how) How are commands typed in a Teams chat recognised and handled?
5. (how) How are the paths in questions 1-4 tested (test seams, fixtures)?
