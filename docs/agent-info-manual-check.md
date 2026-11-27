# Agent Info local manual check (tmux)

This uses only the local `compose-draft-demo-server.ts` Unix-socket fixture and a private temporary client config. It does not connect to an organization server or read/write normal client settings.

From the `agentorg-tui` repository root:

```sh
export AGENT_INFO_DEMO_DIR="$(mktemp -d /tmp/org-tui-agent-info.XXXXXX)"
tmux new-session -s agent-info-demo
```

In the first tmux pane, start the local fixture:

```sh
node_modules/.bin/tsx scripts/compose-draft-demo-server.ts "$AGENT_INFO_DEMO_DIR/server.sock"
```

Split the window with `Ctrl-b %`. In the second pane, start the TUI with the fixture socket and a private config path:

```sh
node_modules/.bin/tsx src/main.ts \
  --socket "$AGENT_INFO_DEMO_DIR/server.sock" \
  --config "$AGENT_INFO_DEMO_DIR/settings.json"
```

Manual checks:

1. Inspect Coordinator (`i`) and confirm Overview, Workspace, Session, Agent, Harness Settings, generic `demo_catalog` / `skills` extension categories, nested/list values, and the unknown `futureAgentInfo` field are shown according to visibility.
2. Open `f` and find the selectable `All · …` row for each displayed category. Toggle Overview and verify its disjoint core fields change together. Toggle a generic extension category and confirm the category choice applies to Writer too, including Writer-only fields, without inventing unavailable values for Reviewer.
3. Open the Skills extension category for Coordinator and Writer and verify only each agent's published entries appear; Reviewer has no synthetic Skills value/category in its summary.
4. Save with `s`, exit Info, and reopen it. The category settings should persist. The selected-field exact overrides should still display as mixed where they differ from the category rule.
5. In the same private config, verify raw JSON (`j`), Show All (`a`), and readable summary toggles. Show All is temporary to one Info visit; JSON/readable toggles and help/picker navigation do not clear it.

Cleanup: quit the TUI and stop the fixture with Ctrl-C, then remove only the private demo directory:

```sh
rm -rf -- "$AGENT_INFO_DEMO_DIR"
```
