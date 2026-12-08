/** HELP is the text `wboard --help` prints. */
export const HELP = `wboard: who is working on which GitHub task

Usage:
  wboard ls [--json] [--done]       print the board once
  wboard web [--port N]             serve the board at http://127.0.0.1:4800, or the next free port
  wboard claim <owner/repo#N>       hold a task (and assign it on GitHub if nobody is)
  wboard update <owner/repo#N>      renew your hold with --phase or --note
  wboard release <owner/repo#N>     let go of a task
  wboard serve [--port N] [--host H] run a presence server (state in memory)
  wboard next [--limit N] [--json]  suggest what to pick up next
  wboard runner                     let the board start sessions on this machine (see runner: in wboard.yml)
  wboard mcp                        run as an MCP server on stdio (tools: next, claim, update, release)
  wboard hook                       for Claude Code hooks and Codex notify: heartbeats for $WBOARD_TASK

Options:
  --config PATH     the config file (default: ./wboard.yml, then ~/.config/wboard/wboard.yml)
  --note TEXT       one line on what is happening now
  --phase P         claimed or coding
  --harness NAME    claude-code, codex, human (default: $WBOARD_HARNESS or human)
  --agent NAME      the agent acting for you, such as claude (default: $WBOARD_AGENT)
  --session ID      names this session (default: $WBOARD_SESSION or machine:harness)
  --no-assign       claim without assigning on GitHub
  --org NAME        for serve: the org whose members may use it (default: the config's org)
  -h, --help        show this help

The GitHub token comes from GITHUB_TOKEN, GH_TOKEN, or \`gh auth token\`.
`;
