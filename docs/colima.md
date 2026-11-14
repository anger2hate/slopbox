# Colima / Docker Desktop file-share shrink

slopbox keeps every durable byte it writes under a single host-level store:
`~/.slopbox` (see the "`.slopbox` folder" section of the README for the layout).

This is a deliberate security property: you can shrink the colima / Docker
Desktop VM file-share to **exactly `~/.slopbox`**, so that if the Linux VM is
ever compromised, the attacker can reach only slopbox's non-secret runtime
state — never `~/.ssh`, `~/.aws`, shell history, or your other projects under
`$HOME`.

---

## Colima

Colima mounts `$HOME` into the VM by default so bind-mount sources under the
home directory resolve inside the VM. To shrink the share to `~/.slopbox`:

1. Stop colima:

   ```sh
   colima stop
   ```

2. Tell colima to mount only `~/.slopbox` (instead of the whole `$HOME`):

   ```sh
   colima start --mount "$HOME/.slopbox:w"
   ```

   The `:w` suffix makes the mount writable. Repeat the `--mount` flag for any
   other specific paths (outside `~/.slopbox`) that a box must bind-mount.

3. Confirm the active mounts:

   ```sh
   colima status
   colima ssh -- mount | grep slopbox
   ```

> **Why this is enough.** slopbox's only real-credential-touching state is
> transient: `secrets.key` (an AES key written once, mounted read-only, and
> deleted on first use by the guard) and `SECRETS_ENCRYPTED` (the AES-encrypted
> credentials blob, passed as an environment variable, never landed as
> plaintext). Everything durable under `~/.slopbox` is therefore non-secret:
> clones, `config.yml`, the agent's `.dsh` home, CA material, and logs.

---

## Docker Desktop

In Docker Desktop → **Settings → Resources → File sharing**, remove `$HOME`
(from the default share list) and add only `~/.slopbox`. Apply & restart.

---

## Blast radius: scorched earth

With all state rooted at `~/.slopbox`, the complete footprint of everything
slopbox has ever written on this machine is one directory:

```sh
rm -rf ~/.slopbox
```

No state scatters into `~/Code/<project>/.slopbox/` anymore.

---

## Custom store location

If you don't want the store under `$HOME`, set `SLOPBOX_STORE` to the directory
you want before running `slopbox up`; slopbox will root all box state there
instead of `~/.slopbox` (and that is the directory you should then add to the
colima/Docker Desktop share).
