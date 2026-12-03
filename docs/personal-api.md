# Connect your own Codex or Claude API

Run `aginti api codex` or `aginti api claude`. Inside the interactive CLI, use `/api codex` or `/api claude`. This opens a text conversation. Type `/exit` to return to AgInTi.

To check a connection without sending a message, run `aginti api codex --status` or `aginti api claude --status`. Press Enter for the official endpoint, type `temp` for the LazyingArt gateway, or enter a compatible base URL. Paste the key when prompted. On a gateway, the command reads the advertised model, generation availability and any allowance associated with that key. Codex reports daily and lifetime amounts in US dollars, including pending reservations. Claude currently has no local allowance report. On an official or custom endpoint the check reads its model catalog. The provider's own billing balance is unavailable through this command.

1. Press Enter for the official API, type `temp` for the LazyingArt gateway, or paste the compatible server’s URL.
2. Check the destination printed above the key prompt. Enter the key issued for that destination. Input is hidden. The key and conversation live in memory until you leave the connection.
3. Choose a model. The picker reads the server’s catalog, groups Codex or Claude models first, and sorts those models by their reported creation dates. The first matching ID is the suggested default. If your OpenAI key lists only general GPT text models, choose one explicitly. A custom server without a model catalog accepts a manually entered ID.

| Connection | Default base | Compatible generation method |
| --- | --- | --- |
| Codex / OpenAI | `https://api.openai.com/v1` | `POST /v1/responses` |
| Claude / Anthropic | `https://api.anthropic.com/v1` | `POST /v1/messages` |
| Custom OpenAI-style server | Enter its base URL | Responses or Chat Completions |
| LazyingArt temp | `https://codex-temp-api.lazying.art` or `https://claude-temp-api.lazying.art` | One bounded text message on the route named above |

A bare host selects its `/v1` base. An explicit base path is preserved. You can also paste the full generation URL, such as `https://example.org/team/v1/chat/completions`. Remote endpoints use HTTPS. For local development, an HTTP URL with the literal loopback address `127.0.0.1` or `[::1]` works.

The temp connection checks authenticated health for its exact model and generation status. A hold displays the reason and stops before submission. A ready gateway accepts one message of up to 2,800 UTF-8 bytes and one request ID per submission. An uncertain reply ends the chat and reports that request ID. A submitted request is never retried automatically.

Official and compatible conversations include earlier successful turns from the same connection. Each temp submission contains only the current message. These text connections send no workspace, files or tool declarations. Ordinary AgInTi agent runs continue to use their configured provider and tools.
