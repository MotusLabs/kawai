## MODIFIED Requirements

### Requirement: Users select a predefined chat profile
The system SHALL offer the profiles resolved from the catalog files for the session's project path, grouped under their providers, when creating a chat session, Claude and Codex profiles alike, each identified by its runtime. The selection SHALL apply to the created session, and its chat view SHALL identify the session's provider and profile. Omitted selections SHALL use Default. Terminal session creation SHALL retain its existing behavior.

#### Scenario: Select a provider profile
- **WHEN** a user creates a chat session with MiMo selected from the resolved catalog
- **THEN** the session is created with MiMo as its profile and the chat view identifies it as MiMo

#### Scenario: Models are grouped by provider
- **WHEN** the resolved catalog's provider Z.AI holds models GLM and GLM Flash
- **THEN** the picker lists both under Z.AI, and a session created on GLM Flash is identified by Z.AI and GLM Flash

#### Scenario: Select a Codex profile
- **WHEN** a user creates a chat session with a Codex profile selected
- **THEN** the session is created as a Codex chat and the picker and chat view identify its profile as Codex

#### Scenario: Project-level catalog extends the picker
- **WHEN** a `.kawai/profiles.json` or `.kawai/providers.json` in the session's project path (or a directory above it) defines an additional model
- **THEN** the picker for that project path offers it alongside the inherited catalog, and project paths without that file do not

#### Scenario: Older client omits the profile
- **WHEN** a chat creation request omits a profile
- **THEN** the session uses Default and retains the backend environment plus the effective global provider overrides from Settings or KAWAI_CHAT_ENV

#### Scenario: Catalog loading fails
- **WHEN** the profile list cannot be loaded for the selected project path
- **THEN** the form reports the failure and does not silently replace a selected runtime with Default

### Requirement: Named profiles configure independent provider sessions
Each named profile SHALL apply its predefined environment configuration to its agent session without changing the backend environment or other sessions. The session's environment SHALL be the backend environment merged per variable with the effective global provider overrides (the store's launch-env entry, else the KAWAI_CHAT_ENV seed value), with profile settings taking precedence over conflicting user, project, or local Claude settings for the profile-controlled variables.

#### Scenario: Effective global provider overrides
- **WHEN** the system assembles a session's environment
- **THEN** each variable takes the credential store's launch-env entry when one exists — imported once from the persisted Settings map at upgrade — otherwise its KAWAI_CHAT_ENV value, merged per variable over the backend environment

#### Scenario: A seed-only sibling key survives
- **WHEN** KAWAI_CHAT_ENV holds two variables and the store holds a launch-env entry for only one of them
- **THEN** the session carries the store's value for that variable and the seed's value for the other — composition is per variable, never wholesale

#### Scenario: Default and named profiles over the merged environment
- **WHEN** Default and a named profile session start from the merged environment
- **THEN** Default preserves that merged configuration, while the named profile retains credentials and unrelated variables and replaces inherited values for profile-controlled routing, model, attribution, and compaction variables

#### Scenario: GLM configuration
- **WHEN** a GLM chat session starts
- **THEN** it uses https://api.z.ai/api/anthropic, starts on Opus, maps Sonnet and Haiku to glm-5.3-flash[1m] and Opus and Fable to glm-5.3[1m], and requests a 1000000-token auto-compact window

#### Scenario: MiniMax and MiMo configuration
- **WHEN** MiniMax or MiMo sessions start
- **THEN** MiniMax uses https://api.minimax.io/anthropic starting on MiniMax-M3 with every Claude tier mapped to MiniMax-M3, and MiMo uses https://api.xiaomimimo.com/anthropic starting on mimo-v2.6-pro[1m] while mapping Sonnet to mimo-v2.6-flash[1m] and Opus, Haiku, and Fable to mimo-v2.6-pro[1m], declaring 1M capacity and requesting a 300000-token auto-compact window unless a role overrides that preference

#### Scenario: Kimi configuration
- **WHEN** a Kimi chat session starts
- **THEN** it uses https://api.moonshot.ai/anthropic starting on kimi-k3[1m] with every Claude tier mapped to kimi-k3[1m] and a 1000000-token auto-compact window

#### Scenario: Profiles do not leak between sessions
- **WHEN** GLM and MiniMax sessions run concurrently on a backend with MiMo model and compaction variables
- **THEN** each receives its own routing and model configuration, GLM's compaction override does not enter MiniMax, and the backend environment is unchanged

#### Scenario: Conflicting Claude settings
- **WHEN** user or project settings specify a different base URL or model for a named profile session
- **THEN** the selected profile's routing and prescribed startup model apply while unrelated project settings remain available

#### Scenario: Global provider settings coexist with profiles
- **WHEN** global provider settings contain a gateway token, a base URL, and model overrides, and Default and GLM sessions start
- **THEN** Default uses the global configuration, GLM uses its catalog routing and controlled model configuration, and both retain the global token without exposing it to clients

