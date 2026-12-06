## Possible Command Ideas

### Direct interaction with `agent` / `guard`

### `slopbox exec agent|guard "<command>"`

Executes the given `command` on either the `agent` or `guard`. Should use `docker exec` .

### `slopbox shell agent|guard `

Get the given `shell` on either the `agent` or `guard`. Should use similar to `docker exec -it`.

**Specified** in [`slopbox-shell-spec.md`](../slopbox-shell-spec.md) — `slopbox shell [service]` (defaults to `agent`).

### `slopbox logs agent|guard`

Should give logs on either `agent` or `guard`.

**Specified** in [`slopbox-shell-spec.md`](../slopbox-shell-spec.md) — `slopbox logs [service] [-f]` (defaults to `agent`; one-shot by default, `-f`/`--follow` streams).

### `slopbox logs`

Should be similar to `docker compose logs` if that's a thing.

### `slopbox network on|off`

Whether the `agent` has direct network egress.


