## Possible Command Ideas

### Direct interaction with `agent` / `guard`

### `slopbox agent|guard exec "<command>"`

Executes the given `command` on either the `agent` or `guard`. Should run similar to `docker exec`.

### `slopbox agent|guard shell "<shell>"`

Get the given `shell` on either the `agent` or `guard`. Should run similar to `docker exec -it`.

### `slopbox agent|guard logs`

Should give logs on either `agent` or `guard`.

### `slopbox logs`

Should be similar to `docker compose logs` if that's a thing.

### `slopbox agent online|offline`

Whether the `agent` has direct network access.


