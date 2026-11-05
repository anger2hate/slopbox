
> **Status:** the transparent-interception approach is now sketched in
> [`tls-interceptor.md`](tls-interceptor.md) (REDIRECT 80/443 → a Node TLS
> interceptor on the guard). This file keeps the earlier idea / endpoint-schema
> notes for reference.

## Main Concept

To allow "transparent" API access for the `agent`. We will proxy API requests through the `guard` using DNS resolution and SSL termination. With the `guard` continuing to be the secret keeper.

This can replace the current routing implementation used by the `guard` for inference. So the change would be to automatically resolve any host names in `baseUrl` to the `guard`. So `baseUrl` would not need to be modified in the dsh config.

Then we could allow for the explicit addition of more API endpoints through the `.slopbox/config.yml`.

We need a somewhat flexible endpoint schema that can express:

* The `host_endpoint`.
* The authorization method.
    * At least setup for Basic Auth and Authorization Header and Custom.
    * Custom needs to be able to provide path to Express middleware function some kind of way.
* The location of the credentials on the host machine.
    * Where on the host machine (the machine running slopbox) are the API credentials located.
        * Ability to sepcifcy ".env", ".json" to locate the "credential".
        * Ability to write custom JS to generate the "credential".
    * The guard will have to pull these credentials on `slopbox up` to proxy requests.


```yaml
guard:
  proxies:
    jira:
      auth: 
        type: 'header'
        header: 'Authorization'
        prefix: 'Bearer'
      credentials:
        path: ./config/prod.json
    slack:
      host_endpoint: api.slack.com
      auth: 
        type: 'header'
        header: 'Authorization'
        prefix: 'Bearer'
      credentials:
        path: ./.env
        key: SLACK_API_KEY
```

