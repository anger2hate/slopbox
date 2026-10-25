
# Dev Plan

* Work off of a new branch, and commit after every turn.
* You must get `npm test` and `npm run lint` passing to be succeed.

----

The runner should take the following steps on build:

1. Read `~/.dsh/.credentials.yaml` convert to base64url encoded json object and pass as `DSH_CREDENTIALS` env variable.

2. Read `~/.dsh/profiles/web/cordis.patch.yml` and turn the yaml into a JSON array `cordisPatch`.

3. Look in the `cordisPatch` array for either `id` equal to `llm-pi-ai` or `name` equal to `@deepseek-ai/dsh-llm-pi-ai` (whatever seems more robust)

4. For the guard, you will create a file called `providers.json` which you will copy to the guard's working dir. This file is the guard's routing table: it maps each provider name to its real upstream `baseURL` and the `apiKeyEnv` ref the guard reads the real key from (see the guard example below). The guard uses it to resolve `http://guard:3000/api/providers/<name>` requests to their upstream targets, so it holds real upstream keys/URLs and never the rewritten proxy entries.

5. For the agent, you will rewrite the providers element inside the `llm-pi-ai` entry in the `cordisPatch` array, pointing every provider's `baseURL` at `http://guard:3000/api/providers/<name>` and its `apiKeyEnv` at the shared proxy key. Then convert the entire `cordisPatch` array back to yaml and store it in the agent's `~/.dsh/profiles/web/cordis.patch.yml`.

6. For the agent, you will write `~/.dsh/credentials` with only 1 ref. The `SLOPBOX_PROXY_KEY`.

## Boundaries

* The guard should receive `DSH_CREDENTIALS` as an env variable. It should not be written to disk.
* You should remove `id` equal to `llm-pi-ai` from `slopbox.patch.yml` (the old version effectively hardcoded the provider setup)
* The current setup is very juvenile and just based on a single provider. A lot of stuff hard coded more or less.
* Simply skip any provider that does not have `apiKeyEnv` or `baseURL`.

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