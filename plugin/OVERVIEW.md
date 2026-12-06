Stargaze (`paseo-watch`) adds a programmatic multi-host monitoring queue and an interactive Stargaze Bot to Paseo, with real-time alert streaming for the Stargaze Android companion app.

Instead of polling conversations with an LLM, the plugin subscribes to Paseo lifecycle hooks (`agent.turn.before`, `agent.turn.after`, `agent.permission.before`, `agent.permission.after`, `agent.archive.after`) and remote host state to collect finished turns, questions, pending permission approvals, and errors with zero model token overhead.

## Setup

Requires Paseo 0.18.1 or later. After enabling the plugin, open **Stargaze** from the sidebar or command palette to initialize the native Stargaze Bot workspace on the host, and configure filtering, Bot defaults, memory, or local media preview directories under **Settings -> Plugins -> Stargaze**.

When paired with the Stargaze Android companion app, connect using either a local network URL or Paseo's official Relay pairing link (`paseo pair --relay`). Android notifications display only the event status, conversation title, and host name, without leaking reply content.

## Capabilities, data access, and limits

- **Zero-token attention queue**: Tracks `permission`, `question`, `failed`, and optional `completed` events across the local daemon and connected remote hosts. Supports direct reply (steer or interrupt), one-click permission approval or denial, batch clearing, and jumping to the source conversation.
- **Native Stargaze Bot and scheduling**: Provides a dedicated native Paseo agent equipped with `watch_*` tools to inspect host attention queues, forward replies, propose permission decisions for human confirmation in the attention queue (Bot decisions are always proposals; final approval always stays on the human queue action), dispatch async tasks to target workspaces, schedule patrol wakeups, and read or update long-term notes and `goal` memories. When **Auto-forward to Bot** is enabled, unhandled attention events from local and remote hosts are automatically deduplicated and forwarded to the Bot, using saved `goal` memories as autonomous guidance within explicit permission boundaries.
- **Persistent state and memory**: Stores queue events, patrol timers, dispatch tracking, and user-managed memory entries (including project `goal` directives) locally under `~/.paseo/plugin-data/paseo-watch/state.json`.
- **Cross-host files and inline previews**: `watch_list_media` discovers file references in another conversation or event; `watch_fetch_media` explicitly retrieves an authorized local or remote file and returns a ready-to-display `fanframe-media` block (`dsh-media` also works). Images open in a lightbox; native audio/video controls support seeking; PDFs and plain text render inline. Remote hosts need this media protocol in Stargaze. Transfers use authenticated Paseo host routes and bounded binary RPC chunks; desktop, web and Android WebView clients create local Blob URLs.
- **Bounded media cache**: Files live in the Bot workspace's `media-cache`, with a 128 MiB file limit (2 MiB for text), 512 MiB capacity and 24-hour TTL. Cleanup removes expired, oldest and incomplete files. Workspace/directory containment, canonical paths and credential restrictions apply; allowing all paths never permits secrets. Forwarded media requires an explicit load click, so external event text cannot authorize reads.
