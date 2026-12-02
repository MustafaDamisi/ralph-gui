# api (delta for add-built-in-terminal)

## ADDED Requirements

### Requirement: Session token
On start, the server MUST generate a random 32-byte hex token, returned by `GET /api/session` as `{ token }` (no CORS headers). Every `/api/terminals` endpoint SHALL require that token, in the `X-Ralph-Token` header (or `?token=` for the event stream), compared in constant time. A missing or wrong token SHALL return 401.

#### Scenario: Token required
- **WHEN** `POST /api/terminals` is called without a token, then with a wrong token, then with the token from `GET /api/session`
- **THEN** the statuses are 401, 401 and 201

#### Scenario: Token changes per start
- **WHEN** two app instances are created
- **THEN** their tokens differ and each is 64 hex characters

### Requirement: Terminal endpoints
The API MUST provide:
- `POST /api/terminals` `{ cols, rows }` → 201 `{ id, cwd }`
- `GET /api/terminals` → the open sessions
- `GET /api/terminals/:id/stream?token=&from=` → SSE of `{ type: "data", data }` and `{ type: "exit", code }` events with ids
- `POST /api/terminals/:id/input` `{ data }`
- `POST /api/terminals/:id/resize` `{ cols, rows }`
- `DELETE /api/terminals/:id`

Unknown ids SHALL return 404. When the PTY module is unavailable, creation SHALL return 503 with the install hint.

#### Scenario: Round trip
- **GIVEN** a fake PTY that echoes its input
- **WHEN** a session is created, `input` is posted with `"echo hi\r"`, and the stream is read until an `exit` event is sent by the fake
- **THEN** the stream contains a `data` event with `echo hi` and then an `exit` event

#### Scenario: Unavailable
- **GIVEN** a PTY loader that throws
- **WHEN** `POST /api/terminals` is called with a valid token
- **THEN** the status is 503 and the error mentions how to install the terminal module
