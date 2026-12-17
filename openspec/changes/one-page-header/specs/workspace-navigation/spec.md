# Spec Delta

## ADDED Requirements

### Requirement: The page heading shows the context name
The page header's heading SHALL show the context name in Sessions and Team mode. With no context name it SHALL show the server workspace name the browser title uses, and with neither it SHALL show `KAWAI`. Names SHALL keep their spelling, case, spaces, and Unicode characters. A long name SHALL truncate on one line without widening the session navigator or pushing the header's other controls out of view. The heading's tooltip SHALL stay `Kawai v<version>` when the server version is known.

#### Scenario: The heading follows the selected chat
- **WHEN** the user selects a chat whose context name is `kawai`, then a chat whose context name is `Manga Studio 日本`
- **THEN** the heading reads `kawai`, then `Manga Studio 日本`

#### Scenario: The heading falls back to the server workspace
- **WHEN** no session is selected and the server reports default project directory `/projects/anime-studio`
- **THEN** the heading reads `anime-studio`

#### Scenario: The heading has a last-resort fallback
- **WHEN** no session is selected and neither server directory has a usable name, or server information has not arrived
- **THEN** the heading reads `KAWAI`

#### Scenario: Leaving a Team page shows the chat's heading
- **GIVEN** a chat whose context name is `kawai` is selected and a Team page is shown
- **WHEN** the user returns to Sessions
- **THEN** the page header's heading reads `kawai`

#### Scenario: A long name truncates in the page header
- **WHEN** the context name is longer than the heading's space
- **THEN** the heading shows it truncated on one line, the session navigator keeps its width, and the connection state stays inside the page header
- **AND** hovering the heading shows `Kawai v<version>`

## REMOVED Requirements

### Requirement: The navigator heading shows the context name
**Reason**: The session navigator no longer has a header; its heading moved into the page header both modes share, so "the navigator keeps its width" no longer describes where a long name truncates.
**Migration**: See "The page heading shows the context name", which keeps the fallbacks, spelling and tooltip rules for the page header's heading, and team-workspace's "Sessions and Team share one page header".
