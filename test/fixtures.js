// Deep-clones plain-JSON fixture data without structuredClone (kept Node-16 compatible).
export function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/* The example cordis.patch.yml from DEV-PLAN, as a JS array. This is what the master
   profile's profiles/web/cordis.patch.yml looks like before rewriting. */
export const MASTER_CORDIS_PATCH = [
  {
    id: 'ui-settings-general',
    name: '@deepseek-ai/dsh-client-ui-settings-general',
    config: {
      welcomeNoticeVersion: '2026-09-28.1'
    }
  },
  {
    id: 'llm-pi-ai',
    name: '@deepseek-ai/dsh-llm-pi-ai',
    config: {
      providers: {
        deepinfra: {
          displayName: 'deepinfra',
          apiKeyEnv: 'DEEPINFRA_API_KEY',
          api: 'openai-completions',
          baseURL: 'https://api.deepinfra.com/v1/openai',
          models: [
            {id: 'deepseek-ai/DeepSeek-V4-Flash-0731', name: 'DeepSeek-V4-Flash-0731'},
            {id: 'deepseek-ai/DeepSeek-V4-Pro-0813', name: 'DeepSeek-V4-Pro-0813'},
            {id: 'zai-org/GLM-5.3', name: 'GLM-5.3'},
            {id: 'Qwen/Qwen3.8-27B', name: 'Qwen3.8-27B'},
            {id: 'moonshotai/Kimi-K3', name: 'Kimi-K3'},
            {
              id: 'XiaomiMiMo/MiMo-V2.6-Pro',
              name: 'MiMo-V2.6-Pro',
              input: ['text', 'image']
            }
          ]
        },
        modal: {
          displayName: 'modal',
          apiKeyEnv: 'MODAL_API_KEY',
          api: 'openai-completions',
          baseURL: 'https://api.modal.com/v1/openai',
          models: [
            {id: 'google/gemini-3.1-pro', name: 'gemini-3.1-pro'},
            {id: 'google/gemini-3.7-flash', name: 'gemini-3.7-flash'},
            {id: 'anthropic/claude-opus-5-5', name: 'claude-opus-5-5'},
            {id: 'anthropic/claude-sonnet-5', name: 'claude-sonnet-5'}
          ]
        }
      }
    }
  },
  {
    id: 'agent-default-model',
    name: '@deepseek-ai/dsh-agent-default-model',
    config: {
      provider: 'deepinfra',
      model: 'deepseek-ai/DeepSeek-V4-Pro-0813'
    }
  },
  {
    id: 'ui-theme',
    name: '@deepseek-ai/dsh-client-ui-theme',
    config: {
      fontSize: 15
    }
  }
]
