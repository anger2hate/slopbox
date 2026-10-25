
# Dev Plan

* Work off of a new branch, and commit after every turn.
* You must get `npm test` and `npm run lint` passing to be succeed.

----

The runner should take the following steps on build:

1. Read `~/.dsh/.credentials.yaml`, serialize the whole parsed object as a base64url-encoded JSON string, and pass it to the **guard** as the `DSH_CREDENTIALS` env variable. It is the guard's only source of the real upstream credentials, and the agent must never see it (see the boundary below).

2. Read `~/.dsh/profiles/web/cordis.patch.yml` and turn the yaml into a JSON array `cordisPatch`.

3. Look in the `cordisPatch` array for either `id` equal to `llm-pi-ai` or `name` equal to `@deepseek-ai/dsh-llm-pi-ai` (whatever seems more robust)

4. For the guard, create a file called `providers.json` under the box's `.slopbox/.dsh` and mount it read-only into the guard container via `docker/compose.yml`. It cannot be baked into the guard image at build time (it is per-box and holds real keys), and the guard gets no other access to the box's `.slopbox`, so a mount is the delivery mechanism. This file is the guard's routing table: it maps each provider name to its real upstream `baseURL` and the `apiKeyEnv` ref the guard reads the real key from (see the guard example below). The guard uses it to resolve `http://guard:3000/api/providers/<name>` requests to their upstream targets, so it holds real upstream keys/URLs and never the rewritten proxy entries.

5. For the agent, rewrite the providers element inside the `llm-pi-ai` entry in the `cordisPatch` array, pointing every provider's `baseURL` at `http://guard:3000/api/providers/<name>` and its `apiKeyEnv` at `SLOPBOX_PROXY_KEY`. Then convert the entire `cordisPatch` array back to yaml and store it in the agent's `~/.dsh/profiles/web/cordis.patch.yml`. Because the ref name changed, update `docker/compose.yml` so the agent's injected credential-ref env matches: replace `DEEPINFRA_API_KEY: ${SLOPBOX_PROXY_KEY}` with `SLOPBOX_PROXY_KEY: ${SLOPBOX_PROXY_KEY}`.

6. For the agent, write `~/.dsh/.credentials.yaml` (note the leading dot + `.yaml`, matching every other credentials path and the existing `dsh-seed.js` writer and its tests) with only 1 ref:

   ```yaml
   version: 1
   refs:
     SLOPBOX_PROXY_KEY: <the proxy token>
   ```

   Then `chmod 0600` it — DSH's credentials provider refuses (and the existing tests assert) owner-only mode. Retire the old `buildFakeCredentials`/`GUARD_CREDENTIAL_REF` path that keyed the fake credential off `DEEPINFRA_API_KEY`, since the ref name is now unified on `SLOPBOX_PROXY_KEY`.

## Boundaries

* The guard should receive `DSH_CREDENTIALS` as an env variable. It should not be written to disk.
* You should remove `id` equal to `llm-pi-ai` from `slopbox.patch.yml` (the old version effectively hardcoded the provider setup)
* The current setup is very juvenile and just based on a single provider. A lot of stuff hard coded more or less.
* Simply skip any provider that does not have `apiKeyEnv` or `baseURL`.
* Rewrite `docker/guard/server.js` to resolve `http://guard:3000/api/providers/<name>` from `providers.json` and swap in the matching provider's real key — dropping the now-single-provider `UPSTREAM_TARGET`/`UPSTREAM_API_KEY` env contract (keep `PROXY_API_KEY` as the shared auth check).
* Remove the now-dead `UPSTREAM_TARGET`/`UPSTREAM_API_KEY` service env from `docker/compose.yml`; add the read-only `providers.json` mount to the guard service and the `SLOPBOX_PROXY_KEY: ${SLOPBOX_PROXY_KEY}` env to the agent service.
* Reuse the box's existing proxy token across restarts so the guard and agent keep agreeing (already handled by `existingProxyToken`; preserve that behavior when the ref name changes).

You should use the following for your tests. Here is an example cordis.patch.yml:

```yaml
# Your patch layer for this dsh profile, applied after every bundle layer:
# a top-level YAML array of loader patch entries (id-targeted config
# overrides, disables, and insert lists; `!!js` expressions allowed).
- id: ui-settings-general
  name: "@deepseek-ai/dsh-client-ui-settings-general"
  config:
    welcomeNoticeVersion: 2026-09-28.1
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      deepinfra:
        displayName: deepinfra
        apiKeyEnv: DEEPINFRA_API_KEY
        api: openai-completions
        baseURL: https://api.deepinfra.com/v1/openai
        models:
          - id: deepseek-ai/DeepSeek-V4-Flash-0731
            name: DeepSeek-V4-Flash-0731
          - id: deepseek-ai/DeepSeek-V4-Pro-0813
            name: DeepSeek-V4-Pro-0813
          - id: zai-org/GLM-5.3
            name: GLM-5.3
          - id: Qwen/Qwen3.8-27B
            name: Qwen3.8-27B
          - id: moonshotai/Kimi-K3
            name: Kimi-K3
          - id: XiaomiMiMo/MiMo-V2.6-Pro
            name: MiMo-V2.6-Pro
            input:
              - text
              - image
      modal:
        displayName: modal
        apiKeyEnv: MODAL_API_KEY
        api: openai-completions
        baseURL: https://api.modal.com/v1/openai
        models:
          - id: google/gemini-3.1-pro
            name: gemini-3.1-pro
          - id: google/gemini-3.7-flash
            name: gemini-3.7-flash
          - id: anthropic/claude-opus-5-5
            name: claude-opus-5-5
          - id: anthropic/claude-sonnet-5
            name: claude-sonnet-5
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: deepinfra
    model: deepseek-ai/DeepSeek-V4-Pro-0813
- id: ui-theme
  name: "@deepseek-ai/dsh-client-ui-theme"
  config:
    fontSize: 15
```

Here is how providers.json should look for the guard:

```json
{
  "providers": {
    "deepinfra": {
      "displayName": "deepinfra",
      "apiKeyEnv": "DEEPINFRA_API_KEY",
      "api": "openai-completions",
      "baseURL": "https://api.deepinfra.com/v1/openai",
      "models": [
        {
          "id": "deepseek-ai/DeepSeek-V4-Flash-0731",
          "name": "DeepSeek-V4-Flash-0731"
        },
        {
          "id": "deepseek-ai/DeepSeek-V4-Pro-0813",
          "name": "DeepSeek-V4-Pro-0813"
        },
        {
          "id": "zai-org/GLM-5.3",
          "name": "GLM-5.3"
        },
        {
          "id": "Qwen/Qwen3.8-27B",
          "name": "Qwen3.8-27B"
        },
        {
          "id": "moonshotai/Kimi-K3",
          "name": "Kimi-K3"
        },
        {
          "id": "XiaomiMiMo/MiMo-V2.6-Pro",
          "name": "MiMo-V2.6-Pro",
          "input": [
            "text",
            "image"
          ]
        },
        {
          "id": "google/gemini-3.1-pro",
          "name": "gemini-3.1-pro"
        },
        {
          "id": "google/gemini-3.7-flash",
          "name": "gemini-3.7-flash"
        },
        {
          "id": "anthropic/claude-opus-5-5",
          "name": "claude-opus-5-5"
        },
        {
          "id": "anthropic/claude-sonnet-5",
          "name": "claude-sonnet-5"
        }
      ]
    },
    "modal": {
    "displayName": "modal",
    "apiKeyEnv": "MODAL_API_KEY",
    "api": "openai-completions",
    "baseURL": "https://api.modal.com/v1/openai",
    "models": [
        {
          "id": "google/gemini-3.1-pro",
          "name": "gemini-3.1-pro"
        },
        {
          "id": "google/gemini-3.7-flash",
          "name": "gemini-3.7-flash"
        },
        {
          "id": "anthropic/claude-opus-5-5",
          "name": "claude-opus-5-5"
        },
        {
          "id": "anthropic/claude-sonnet-5",
          "name": "claude-sonnet-5"
        }
      ]
    }
  }
}
```

And here is how the cordis.patch.yml should look for the agent:

```yaml
# Your patch layer for this dsh profile, applied after every bundle layer:
# a top-level YAML array of loader patch entries (id-targeted config
# overrides, disables, and insert lists; `!!js` expressions allowed).
- id: ui-settings-general
  name: "@deepseek-ai/dsh-client-ui-settings-general"
  config:
    welcomeNoticeVersion: 2026-09-28.1
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      deepinfra:
        displayName: deepinfra
        apiKeyEnv: SLOPBOX_PROXY_KEY
        api: openai-completions
        baseURL: http://guard:3000/api/providers/deepinfra
        models:
          - id: deepseek-ai/DeepSeek-V4-Flash-0731
            name: DeepSeek-V4-Flash-0731
          - id: deepseek-ai/DeepSeek-V4-Pro-0813
            name: DeepSeek-V4-Pro-0813
          - id: zai-org/GLM-5.3
            name: GLM-5.3
          - id: Qwen/Qwen3.8-27B
            name: Qwen3.8-27B
          - id: moonshotai/Kimi-K3
            name: Kimi-K3
          - id: XiaomiMiMo/MiMo-V2.6-Pro
            name: MiMo-V2.6-Pro
            input:
              - text
              - image
      modal:
        displayName: modal
        apiKeyEnv: SLOPBOX_PROXY_KEY
        api: openai-completions
        baseURL: http://guard:3000/api/providers/modal
        models:
          - id: google/gemini-3.1-pro
            name: gemini-3.1-pro
          - id: google/gemini-3.7-flash
            name: gemini-3.7-flash
          - id: anthropic/claude-opus-5-5
            name: claude-opus-5-5
          - id: anthropic/claude-sonnet-5
            name: claude-sonnet-5
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: deepinfra
    model: deepseek-ai/DeepSeek-V4-Pro-0813
- id: ui-theme
  name: "@deepseek-ai/dsh-client-ui-theme"
  config:
    fontSize: 15
```