
# Tool like interace

```yml
guard:
  proxies:
    - jira:
      host_endpoint: api.jira.com
      auth: 'authorization'
      credentials_path: ./config/prod.json
    - slack:
      host_endpoint: api.slack.com
      auth: 'authorization-bearer'
      credentials_path: ./.env
  exec:
    - github:
      commands:
        - git clone
        - git pull *
        - git push *
      credentials_path: ~/.ssh/ids_rsa
    - aws:
      command: 'aws *'
      credentials_mount: ./.aws/credentials:~/.aws/credentials
```