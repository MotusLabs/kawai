## RENAMED Requirements

- FROM: `### Requirement: WebSocket compression is opt-in`
- TO: `### Requirement: WebSocket compression applies to large non-terminal messages`

## MODIFIED Requirements

### Requirement: WebSocket compression applies to large non-terminal messages
The server SHALL offer WebSocket deflate unless the effective `KAWAI_WS_DEFLATE` value is `false`, with `AGENTBOARD_WS_DEFLATE` as the deprecated fallback. For negotiating clients, `true` SHALL compress all outbound messages. The default SHALL compress only non-terminal messages whose full serialized outbound form is at least 16,384 UTF-8 bytes. Clients that do not negotiate SHALL receive every message uncompressed. Negotiation also permits compressed inbound messages.

#### Scenario: Large chat snapshot compressed by default
- **WHEN** the server starts with neither spelling set and sends a 500 KiB chat snapshot to a client that accepts compression
- **THEN** the snapshot is sent compressed

#### Scenario: Compression off by default
- **WHEN** the server starts in default mode and sends a 64 KiB terminal output frame or a 2 KiB session update
- **THEN** that message is sent uncompressed

#### Scenario: The threshold is decided in encoded bytes
- **WHEN** the server in default mode sends a non-terminal message whose encoded UTF-8 size is 16,383 bytes and one whose encoded size is 16,384 bytes to a client that accepts compression
- **THEN** the 16,383-byte message is sent uncompressed and the 16,384-byte message is sent compressed

#### Scenario: Compression enabled explicitly
- **WHEN** the effective setting is `true` and the client accepts compression
- **THEN** WebSocket messages are compressed, terminal output included

#### Scenario: Compression disabled explicitly
- **WHEN** the effective setting is `false`
- **THEN** the server offers no compression and every message is sent uncompressed

#### Scenario: Client without compression support
- **WHEN** a client connects without accepting per-message compression
- **THEN** every message to it is sent uncompressed, whatever the setting

#### Scenario: The current setting takes precedence over the alias
- **WHEN** both spellings are nonempty
- **THEN** `KAWAI_WS_DEFLATE` selects the mode, with the warned legacy fallback used only if the current spelling is empty or absent

#### Scenario: A client sends a compressed message after negotiation
- **WHEN** a client negotiates deflate and sends a compressed text message
- **THEN** the server's message handler receives the original text
