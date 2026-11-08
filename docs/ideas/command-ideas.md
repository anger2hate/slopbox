## Possible Command Ideas

### Direct interaction with `agent` / `guard`

### `slopbox exec agent|guard "<command>"`

Executes the given `command` on either the `agent` or `guard`. Should use `docker exec` .

### `slopbox shell agent|guard `

Get the given `shell` on either the `agent` or `guard`. Should use similar to `docker exec -it`.

### `slopbox logs agent|guard`

Should give logs on either `agent` or `guard`.

### `slopbox logs`

Should be similar to `docker compose logs` if that's a thing.

### `slopbox network on|off`

Whether the `agent` has direct network egress.


