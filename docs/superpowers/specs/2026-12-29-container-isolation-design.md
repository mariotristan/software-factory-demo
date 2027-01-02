# Container isolation for live mode: design

Status: proposal, for issue #6. This document does not close the issue. It assumes the dependency-folder and environment allow-list work in PR #85 (#67) lands first.

## Problem

Live mode runs model-written tests on the host with the presenter's permissions. Today the sandbox (`server/sandbox.js`) gives them a throwaway copy of the project, a minimal environment (no API key) and their own process group that is killed on timeout or cancel. That is not isolation: a test can still read the user's files, use the network, fill the disk or use all CPUs. It is fine for a presenter's own requests on a trusted laptop. It is not fine if clients type their own requests.

## Goals and non-goals

Goals: run the test command (and later a preview server) in a container with no network, limited resources and only the files it needs. Keep the current sandbox as the default so the demo runs anywhere. Make the container optional and opt-in.

Non-goals: protect against a malicious operator, defend against kernel or runtime escapes, isolate the Node server itself, or add a runtime dependency to the repo.

## Runtime choice

| Option | For | Against |
| --- | --- | --- |
| Docker | Most common, simple CLI, good docs, Docker Desktop on Mac and Windows | Daemon with root by default, licensing on Desktop, heavy to install for a demo |
| Podman | Daemonless, rootless by default, CLI compatible with Docker | Mac and Windows need a VM (`podman machine`), less common on laptops |
| Lighter (bubblewrap, `sandbox-exec`, Node permission model) | No image, fast start | Linux only, deprecated on macOS, or too weak (Node permissions do not cover child processes or network well) |
| VM or microVM | Strongest | Too heavy for this repo |

Recommendation: support the Docker-compatible CLI, so `docker` and `podman` both work through one code path. The server calls a single configured binary (`--container docker|podman`, or auto-detect `docker` then `podman`). It runs the binary with `spawn` and an argument list, never through a shell, as it does today. No npm dependency is needed. Lighter options stay out of scope: they do not work on all three desktop systems.

## Image

One small image with the language toolchains the operator needs, named in an option (`--container-image`), default `node:22-slim`. The server never builds or pulls images itself. If the image is missing, start-up prints the `docker pull` command and stops. A non-Node project needs its own image that has its runtime and the test command. Image choice is an operator decision, like `--test-command`.

## Mounts

- Project copy: the sandbox already creates a throwaway copy under `.tmp/run-*` (secrets, `.git`, symlinks and ignored files already removed). Mount that folder at `/work` as read-write. The copy is disposable, so the container can write to it (test caches, snapshots). Agent-written files are still applied by the host through `assertSafePath`, as now. The container never decides what is writable.
- Dependency folder (#67): in `copy` mode the folder is already inside the copy, so nothing more is needed. In `link` mode a symlink to a host path would not resolve inside the container, so the container runner mounts the real dependency folder at `/work/<deps>` as **read-only** and does not create the symlink. Read-only is the safer default and matches the rule that agents never write to it. Tools that must write into it (for example `.venv` bytecode, already handled by `PYTHONDONTWRITEBYTECODE`) should use `copy` mode. Dependencies built for the host OS (native modules, a Mac `.venv`) will not run in a Linux container. That is a limit to document: use `copy` with an image that matches, or install inside the image.
- Nothing else is mounted: no home folder, no Docker socket, no `.git`, no credentials. The container runs as a non-root user (`--user` with the host uid, or a fixed `1000`), with `--read-only` root filesystem, a small `--tmpfs /tmp`, `--cap-drop ALL` and `--security-opt no-new-privileges`.

## Environment variables

Use `--env NAME=value` flags built from the same function that builds the host environment today: `PATH` is the image's own (not the host's), `HOME=/tmp`, `PYTHONDONTWRITEBYTECODE=1`, plus only names in `passEnv` (#67, already screened for key, token and password patterns and for `AWS_*`, `GITHUB_*`, `ANTHROPIC_*`, `OPENAI_*`, `AZURE_*`, `FACTORY_*`). Never use `--env-file` or `-e NAME` without a value from a host file. Never forward the whole host environment. Values appear in the process list of the host, which is acceptable because secrets are already refused; note it in the README.

## Network

Tests run with `--network none`. A project whose tests need the network would fail, which is the intended, visible result. The dependency install is the operator's job before the run (#67), so tests should not need the network. If a later need arises, an operator flag could allow a named network, but this design does not add it.

For the preview server (#22) the container needs to accept connections. Do not use `--network none` there. Publish one port bound to loopback only (`-p 127.0.0.1:<port>:<port>`) and keep outbound traffic off where the runtime allows it (for example an internal network). See the last section.

## Limits

Flags, with defaults the operator can override: `--memory 512m --memory-swap 512m` (no swap), `--cpus 1`, `--pids-limit 256`, and a size limit on the tmpfs and the working copy. The existing timeout (30 seconds by default) stays in the server, which is the source of truth for time. Containers are also started with a host-side `--stop-timeout`, but the server does not rely on it. Output is still capped at 1 MB by the existing `collect` function. The host-side file limits in `LIMITS` already bound the copy.

## Cancel and cleanup

Killing the `docker run` client does not reliably stop the container. So:

1. Start each container with `--name factory-<run>-<n>` and `--rm`, and with a label `software-factory=<server pid>`.
2. On timeout or abort, run `docker kill <name>` (then `docker rm -f <name>`), and also kill the client process as today. Treat "no such container" as success.
3. On server start, remove leftover containers with that label from earlier crashed runs. On exit (SIGINT, SIGTERM) kill the containers of the current server.
4. The throwaway folder is removed by the existing `cleanup()`.

A timeout or cancel still counts as a failed test run, as it does now.

## Fallback when no runtime exists

The container is opt-in. Default is the current host sandbox, and nothing changes for anyone who does not ask. With `--sandbox container`:

- No runtime, daemon not running, or image missing: the server refuses to start live mode and prints what is missing. It does **not** silently fall back to the host sandbox, because someone who asked for isolation would not notice they lost it.
- `--sandbox auto` (optional) may use a container when present and otherwise the host sandbox, and the page and `/api/status` say which is in use. Recorded mode never needs a container.

The sandbox mode is an operator option, never set from the browser. The page shows a plain label ("Tests run in a container" or "Tests run on this computer") so the audience knows. That label needs English and Spanish strings.

## What it protects against, and what it does not

Protects against, for the test step:

- Reading or writing files outside the project copy (home folder, SSH keys, other projects).
- Calling the network, including sending data out or attacking the local network.
- Using all memory, CPU or processes, and fork bombs (limits).
- Leaving background processes after a run (the container is removed).

Does not protect against:

- A container runtime or kernel escape. Containers share the host kernel; this is not a VM.
- Anything the operator chooses to pass: `passEnv` values and a writable dependency folder.
- Read access to the project files and read-only dependencies inside the container (they are mounted on purpose).
- The Node server itself, the model providers, and the files the server writes through `applyFiles`. Those are already restricted by the allow-list, not by the container.
- Malicious or wrong content in the approved change. Isolation runs the tests safely; it does not make the code safe to ship.
- Docker daemon risks: anyone who can run `docker` is effectively root on a standard install. Podman rootless reduces this.

The README must say this plainly, next to the existing live-mode caveat, and keep saying that the default sandbox is not isolated.

## Testing

In CI there is no guarantee of a container runtime, and the unit tests must not need one.

- Put the container command behind a small runner interface: `buildRunArgs(project, dir, options)` returns the argument list, and `runTests` takes an injectable `spawn`. Fast unit tests assert the argument list: `--network none`, memory, cpus and pids flags, `--cap-drop ALL`, `--read-only`, non-root user, only the allowed `--env` names, the read-only dependency mount, no other mounts, no shell, a unique name and label.
- A fake runtime: a script in `server/test/fixtures/` named `docker` that records its arguments and, for the test command, runs it on the host in the copy (or sleeps, or prints fixed TAP output). Point the server at it with the `--container` path. It lets tests cover pass, fail, timeout, abort (the fake records a `kill` call), missing image and missing runtime, and the startup cleanup of labelled containers.
- The existing sandbox tests run in both modes (the fake stands in for the container), matching the strategy's "tests still pass in both sandbox modes".
- A test that the host sandbox stays the default, and that `--sandbox container` without a runtime refuses to start.

Manual verification, on a machine with Docker and again with rootless Podman, and on macOS and Linux:

- The sample app and one real project with `--deps` in `copy` and `link` modes pass.
- A test that calls the network fails; a test that reads `~/.ssh` finds nothing; a test that allocates too much memory or loops forever is stopped.
- Cancel during a run removes the container (`docker ps -a`). Killing the server with a run in progress leaves nothing after the next start.
- Native dependencies built for the host fail with a clear message.

An optional CI job on a Linux runner (which has Docker) can run the real-container tests behind an environment switch; it is not required for merge.

## How this sets up #22 and #68

- #22 (real preview): the plan already says to serve the preview from inside the container when one is available. The runner here becomes a `start` operation that returns a handle (name, port) as well as a `run` operation. The preview uses the same image, mounts, limits and cleanup, but publishes one loopback port, and Roll back is `docker rm -f` plus removing the preview folder. Because the design above never relies on the host network for tests, preview is the only place a port opens, and it is easy to audit. Without a runtime, #22 stays on its static-preview variant, not a host-served process.
- #68 (write back): the container only sees the throwaway copy, never the user's project folder. Write-back therefore stays a host-side action after approval, using the same allow-list and credential rules, and it is unaffected by the container. The container never gets the `.git` folder, which keeps branch and patch creation out of reach of model-written code.

## Recommendation: go, for the test step only, after #67 merges

Build a minimal version: an opt-in container runner for the test command with the flags above, fake-runtime tests, README text, and the page label. It is contained (one new file plus a branch in `createSandbox`, no new dependency, no change to the default). Defer the preview server part to #22, which should reuse this runner. Do not build a VM path.

Conditions: keep the host sandbox the default; refuse rather than silently fall back when a container was requested; do not merge the build before PR #85 is merged, because it changes the same `sandbox.js` and project options.

## Open questions for the owner

1. Docker only, or must Podman be supported and tested? The design allows both, but manual checks double.
2. Is the opt-in flag enough, or should live mode with a non-sample project (`--app`) require a container unless `--sandbox host` is given?
3. Which image or images should be documented (Node only, or also Python)? Who owns keeping them current?
4. Is "native dependencies from the host do not work in a Linux container" acceptable, or should the operator flow install dependencies inside the image?
5. Should `--sandbox auto` exist, or is an explicit choice better?
6. Should a Linux CI job run the real-container tests, given the cost and the visual-baseline workflow already using Actions?
7. Should `passEnv` values be refused in container mode unless passed through a file mounted read-only, to keep them out of the host process list?
