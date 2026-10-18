# Security posture

This document records an evidence-based audit of the sandbox, done by running
read-only posture inspection from inside the container. It is **not** a proof
of security (no such proof exists); it is the concrete, verifiable state of the
attack surface at the time of writing.

## Environment topology

Key fact: the Docker daemon used inside is a **private in-container `dockerd`**,
NOT a mount of the host's `/var/run/docker.sock`. Evidence: `docker ps -a` and
`docker images` return empty even while the macOS host's Docker is busy running
this very stack. There is no socket bridge to the host daemon.

## Current configuration: `privileged: true`

Docker-in-Docker runs under `privileged: true`. This grants every capability,
all block devices (`/dev/vda`, `loop*`, `nbd*`), and `/dev/mem`/`kmsg`/`port`.

## What `privileged: true` means for risk

### Residual risk (real, stays inside the VM)
- **`SYS_ADMIN`** + **`SYS_RAWIO`** + block devices → an adversary can read the
  linuxkit VM's root disk (`dd if=/dev/vda1`) and mount it. This means
  **"root inside the linuxkit VM."**
- **`SYS_MODULE`** → can load kernel modules inside the VM.
- **Shared mount propagation** (`/` is `master:190` shared) → mounts could
  theoretically propagate outward within the VM.
- **Internet egress** → data already readable through `/slop` can be exfiltrated
  by a prompt-injected agent. This is the most *realistic* threat.

### What is (still) NOT directly reachable
- **macOS filesystem.** No `/Users`, no host home dir, no macOS disk is mounted
  or exposed. The path to macOS is gated by `fuse.grpcfuse` (the sandboxed
  `/slop` and `.dsh` bridge) + the linuxkit VM + the Docker-Desktop hypervisor.
- **The host Docker daemon.** The inner `docker.sock` is private to this
  container; there is no socket bridge to the macOS host's Docker.

## Honest bottom line

- `privileged: true` = **root-equivalent inside the linuxkit VM**, NOT root on
  macOS. The boundary to the actual Mac remains unbroken by anything observed.
- A prompt-injected agent's **realistic** impact is: read/exfiltrate it's working directory,
  and own/abuse the disposable linuxkit VM.
- Tighter configs (cap-scoped DinD, rootless DinD) are **not achievable** in
  this nested Docker-Desktop/linuxkit environment:
  - cap-scoped DinD is blocked by the `CAP_BPF` bounding-set wall (above).
  - rootless DinD is blocked by `newuidmap` failing inside the nested user
    namespace (see the `rootless-docker` branch).

