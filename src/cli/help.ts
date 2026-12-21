/** HELP is the text `wboard --help` prints. */
export const HELP = `wboard: who is working on which GitHub work item (wb is short for wboard.)

Usage:
  wboard ls [--json] [--done]       print the board once: grouped on a terminal, one card per line when piped
                                    (column, priority or -, id, holder, title, machine, tab-separated)
  wboard ls --watch [--interval S]  redraw the board when presence changes, and refetch GitHub every S seconds
                                    (default 60); piped, prints a fresh block per redraw, then a blank line
  wboard watch [--json]             print one line per presence change until stopped (needs server:): time, event,
                                    work item, holder, activity, note, machine, tab-separated, or JSON lines with --json.
                                    Events are held (already held when it connects), claim, renew, release
  wboard web [--port N]             serve the board at http://127.0.0.1:4800, or the next free port
  wboard claim <work-item>... | -   hold work items (and assign each on GitHub if nobody is); - reads work items from
                                    stdin, one per line (the first field that is a work item), so ls and next pipe in
  wboard attach <owner/repo#N> --session ID
                                    claim a work item for a running session, so \`wboard hook\` sends its heartbeats
  wboard attach --clear --session ID  forget an attached session
  wboard update <work-item>... | -  renew your holds with --activity or --note
  wboard release <work-item>... | - let go of work items
  wboard run <owner/repo#N> -- CMD  hold a work item while CMD runs: renew the hold, release it when CMD ends, and
                                    exit with CMD's exit code (127 if it cannot start); a held work item never starts CMD
  wboard serve [--port N] [--host H] run a presence server (state in memory)
  wboard next [--limit N] [--json]  suggest what to pick up next; piped, one line each: id, title, reason, url
  wboard log export [--after SEQ] [--count N] [--out FILE]
                                    download the org's event log as NDJSON (needs export authorization)
  wboard log verify FILE            check an export offline; prints the first broken seq
  wboard host                       let the board start runs on this machine (see host: in wboard.yml)
                                    (wboard runner still works as an alias for one release)
  wboard mcp                        run as an MCP server on stdio (tools: next, claim, update, release)
  wboard hook                       for Claude Code hooks and Codex notify: heartbeats for $WBOARD_TASK or an attached session

Options:
  --config PATH     the config file (default: $WBOARD_CONFIG, then ./wboard.yml, then ~/.config/wboard/wboard.yml)
  --note TEXT       one line on what is happening now
  --activity A      claimed or coding (--phase is the old name, kept for one release)
  --harness NAME    claude-code, codex, human (default: $WBOARD_HARNESS or human)
  --agent NAME      the agent acting for you, such as claude (default: $WBOARD_AGENT)
  --session ID      names this session (default: $WBOARD_SESSION or machine:harness);
                    for attach, the harness's session ID (Claude Code's session_id)
  --url LINK        for claim, update, attach: the live session's https://claude.ai/code/session_… link
  --clear           for attach: forget the session instead of attaching it
  --no-assign       claim or attach without assigning on GitHub
  --org NAME        for serve: the org whose members may use it (default: the config's org)
  --watch           for ls: keep redrawing (not with --json)
  --interval S      for ls --watch: seconds between GitHub refetches, 10 to 3600 (default 60)
  -h, --help        show this help

ls and next print nothing on stdout and exit 1 when there is nothing to show (\`[]\` with --json), like grep.
An option the command does not take is an error (exit 2). With no command, this help goes to stderr (exit 2).

The GitHub token comes from GITHUB_TOKEN, GH_TOKEN, or \`gh auth token\`.
`;
