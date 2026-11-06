
How the guard gives authenticated access to the agent without revealing secrets.

In `config.yml`:

```yaml
services:
  ## Example of a seeded LLM service from DSH home in `~/.dsh`.
  deepinfra:
    endpoint: https://api.deepinfra.com/api/providers/deepinfra 
    auth: header # default
    credentials:
      type: yaml # explicit path when filename is ambiguous
      path: ~/.dsh/.credentials
      name: refs.DEEPINFRA_API_KEY
    proxy_secret: this-is-fake # default to AES encryption of the real key string with a randomly generated key 

  # Examples of easy endpoint hookups. Users will have to do these manually via the config file.
  slack:
    endpoint: https://api.slack.com
    secret:
      name: SLACK_API_KEY
      path: ./.env
      
  linear:
    endpoint: https://api.linear.com
    credentials:
      name: LINEAR_API_KEY
      type: env
      
  jira:
    endpoint: https://api.jira.com
    credentials:
      name: jira.api_key
      type: ./config/guard.json

  # Future, but make sure that the archietcture accomodates for this later.
  aws:
    endpoint: https://amazonaws.com
    auth: 'sigv4'
    credentials:
      path: ~/.aws/credentials
      type: aws
```

The default `auth` mode: `header`

If the endpoint matches one of the endpoints in `services`, then in the HTTP header do a blind find and replace of all instances of `proxy_secret` with the actual API key.

Need to confirm that unlike HTTP body. Risk of blind swap in HTTP header should be fine.

## Modified DSH Seeding

We should be able to seed LLM providers like we had done previously. Use the `baseUrl` to generate `endpoint`.

## Secret Deployment

Before the runner starts the `guard` during `slopbox up`, the runner will:
1. Create a `secrets` object in javascript with the `services` name as the key and the value as either a `string` or `object` depending on the `type` of `credentials`. So in the base case, `auth: header`, it's simply a string.
2. The runner should create an AES key and encrypt the stringified version of the `secrets` object.
3. The runner should then put the AES in a mounted folder on the guard.
4. The runner should then start the guard with `SECRETS_ENCRYPTED` as an env variable.
5. On startup of the nodejs proxy service, the guard should decrypt the `SECRETS_ENCRYPTED` env variable using the key and then delete the key.
6. At this point the secrets are only avaiable in the guard's memory and when the guard container stops the secrets are unrecoverable from the guard.

## Benefits of this approach

1. Credentials can be located wherever makes the most sense and don't have to be copied to any new disk locations.
2. Reading the env variables won't reveal the secrets because of encryption. And once the key is deleted on startup, they cannot be recovered.
3. Once the guard stops, access to those keys is unrecoverable without a subsequent call to `slopbox up`.