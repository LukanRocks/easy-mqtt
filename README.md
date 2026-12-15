# easy-mqtt

[![Publish Docker Image](https://github.com/LukanRocks/easy-mqtt/actions/workflows/docker-publish.yml/badge.svg)](https://github.com/LukanRocks/easy-mqtt/actions/workflows/docker-publish.yml)

Run a **Mosquitto MQTT broker** and a **web admin UI** in a single Docker container.
One bind mount at `/data` keeps broker settings, retained messages and administrative data across restarts.

## Features

- See client, group and role counts on a dashboard with light and dark themes.
- Manage clients, groups and roles, including direct and inherited role assignments.
- Edit role ACLs and broker defaults, check client permissions and see who uses a role.
- Review administrative changes in a searchable activity log.

## Quick start (Docker)

Start the container from the directory containing [docker-compose.yml](docker-compose.yml).

```bash
docker compose up -d
docker compose logs -f
```

Open [http://localhost:8080](http://localhost:8080) and sign in as `admin` with the password
printed on first startup. The Compose file pulls `ghcr.io/lukanrocks/easy-mqtt:latest`,
publishes MQTT on port `1883` and stores persistent data under `./data` on the host.

Create a client for each device. The starter `devices` role allows publishing and subscribing
to all application topics. For narrower access, create a role with the topic filters each device needs.

## Configuration

Set environment variables under `services.easy-mqtt.environment` in the Compose file.
The first two settings apply only when the container initializes a new Dynamic Security configuration.

| Variable | Docker default | Purpose |
| --- | --- | --- |
| `DYNSEC_ADMIN_USER` | `admin` | Initial administrator account. |
| `DYNSEC_ADMIN_PASSWORD` | Generated | Initial password. Only generated passwords are printed in the logs. |
| `MQTT_HOST` | `localhost` | Broker host used by the web server. |
| `MQTT_PORT` | `1883` | Broker port used by the web server. |
| `MQTT_MAX_CONNECTIONS` | `32` | Maximum pooled MQTT connections, including pending connections. |
| `CONNECTION_IDLE_MS` | `300000` | Idle time before closing a pooled connection, in milliseconds. |
| `COMMAND_TIMEOUT_MS` | `5000` | Time to wait for a broker command, in milliseconds. |
| `PORT` | `80` | HTTP port inside the container. |
| `WEB_DIR` | `/app/web` | Directory containing the built web UI. |
| `COOKIE_SECURE` | `false` | Set to `true` when serving the UI over HTTPS, including behind a reverse proxy. |
| `SESSION_TTL_SECONDS` | `28800` | Session lifetime in seconds. |
| `SESSION_SECRET_FILE` | `/data/session-secret` | File containing the generated session secret. |
| `SESSION_SECRET` | Unset | Overrides the secret file when at least 32 characters long. |
| `DATA_DIR` | `/data` | Base directory for container initialization and admin data. |
| `ADMIN_DATA_DIR` | `/data/admin` | Writable directory for `audit.json`. Defaults to `admin` under `DATA_DIR`. |
| `AUDIT_MAX_ENTRIES` | `2000` | Number of recent activity records to keep. |
| `AUDIT_STDOUT` | `false` | Also write activity records to the container log. |

To add TLS or WebSocket listeners, place a `.conf` file in `./data/config/`, publish the
corresponding ports and restart the container. The first run creates `tls.conf.example` in that directory.

## Architecture and authentication

```mermaid
flowchart TD
    Browser[Admin browser] -->|HTTP| Web
    subgraph Container[Easy-MQTT container]
        Web[Node.js web UI and API] -->|MQTT| Broker[Mosquitto with Dynamic Security]
    end
    Devices[MQTT clients] -->|MQTT| Broker
    Web -->|Session secret and audit log| Data[("/data")]
    Broker -->|Configuration and persistence| Data
```

The UI uses Mosquitto's Dynamic Security accounts. Sign in with a client that holds the
`admin` role. The server seals the credentials in an encrypted cookie and sends commands
to Mosquitto as that client. Sessions with the same credentials share an MQTT connection.

Each server process serializes configuration changes and records its own activity.
Changes made by external tools or other instances fall outside that queue and local log.
If a save returns HTTP 409, reload the current broker state before retrying.
Keep the audit directory private. Records can include client names, topics and descriptions.

## Local development

Requires Node ≥ 22, pnpm, and a Mosquitto broker with the dynsec plugin.

```bash
pnpm install

# Start a local dynsec broker (example, using a Homebrew mosquitto):
#   mosquitto_ctrl dynsec init ./data/dynamic-security.json admin
#   mosquitto -c <conf pointing plugin_opt_config_file at that file>

pnpm dev          # web on :5173 (proxying /api → server on :3001), server on :3001
```

### Monorepo layout (pnpm workspace)

| Path              | Purpose                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `packages/dynsec` | Framework-agnostic dynsec-over-MQTT protocol client + Zod schemas. Concurrency-safe via the protocol's `correlationData` field. |
| `apps/server`     | Hono API (typed RPC via `hc`) + serves the built SPA. Holds the pooled MQTT connections.                                        |
| `apps/web`        | Vite + React + TanStack (Router/Query/Table/Form) + Tailwind + shadcn/ui.                                                       |
| `docker/`         | Dockerfile, s6 service tree, `bootstrap.sh`, `mosquitto.conf`.                                                                  |

See [AGENTS.md](AGENTS.md) for the `/apps` + `/packages` convention and the workspace's supply-chain settings.

### Scripts

| Command          | Description                          |
| ---------------- | ------------------------------------ |
| `pnpm dev`       | Run web + server in watch mode.      |
| `pnpm build`     | Build the SPA and the server bundle. |
| `pnpm typecheck` | Type-check every package.            |
| `pnpm test`      | Run all unit tests.                  |

## Testing

Run `pnpm test` for unit tests. Use a disposable Mosquitto broker with Dynamic Security for
integration tests. They create temporary clients, groups and roles and exchange MQTT messages.

```bash
DYNSEC_IT=1 pnpm --filter @easy-mqtt/dynsec test
```

The integration tests read `MQTT_TEST_HOST` (`localhost`), `MQTT_TEST_PORT` (`1883`),
`MQTT_TEST_USER` (`admin`) and `MQTT_TEST_PASS` (`password`).

## Contributing

Commits follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, …), which a commitlint `commit-msg` hook enforces. A `pre-commit` hook runs Prettier on staged files. Both hooks install automatically when you run `pnpm install`.

## License

[MIT](LICENSE)

Inspired by [zivillian/dynamic-security-admin](https://github.com/zivillian/dynamic-security-admin).
