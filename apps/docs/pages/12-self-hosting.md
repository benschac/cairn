# Self-host a team workspace

The hosted app runs in your Cloudflare account. Its Worker serves the site, D1 stores workspace records, and each PRD has a Durable Object with its own SQLite history. Large revision bodies live in R2. Use a domain in that Cloudflare account and configure the sender `sign-in@mail.<your-domain>` for sign-in links and invitations.

Install the repository's locked dependencies with `pnpm install --frozen-lockfile`. Authenticate Alchemy to the intended Cloudflare account. Export `PRDDD_STAGE` in the shell that runs both commands. The package scripts use it to select the Alchemy stage and default to `prod`. Set the remaining values in that environment or in `apps/hosted/.env`. Exported values take precedence. Keep secrets out of version control.

| Setting              | What to supply                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| `PRDDD_DOMAIN`       | Your site domain. Configure the sender on a subdomain.                                            |
| `PRDDD_STAGE`        | The stage prefix for this deployment's resources. Keep it stable across upgrades.                 |
| `PRDDD_AUTH`         | A comma-separated list of sign-in methods: `github`, `google`, `cloudflare` and `email`.          |
| `PRDDD_BILLING`      | Use `off` for a self-hosted team. Every workspace then has self-hosted entitlements.              |
| `PRDDD_SOCIAL_IMAGE` | A required, publicly accessible HTTPS image URL without credentials.                              |
| `PRDDD_SUPPORT`      | The email address or absolute HTTPS URL where your users can reach the operator.                  |
| `OPERATOR_TOKEN`     | A deployment secret used to authorize backup and restore. Keep it in the operator's secret store. |

`OPERATOR_TOKEN` unlocks a full export of every workspace, so the deploy refuses one shorter than 32 characters. Generate it with `openssl rand -base64 32`.

If you enable GitHub or Google, supply the matching OAuth credentials through Alchemy: `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`, or `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Email-only sign-in with billing off needs neither OAuth nor Stripe credentials.

If you enable Cloudflare, register your own public OAuth client with Cloudflare, with no client secret, and set its client ID as `PRDDD_CLOUDFLARE_CLIENT_ID`. Cloudflare accepts the client once its domain is verified. Its redirect URI is `https://<your-domain>/api/auth/callback/cloudflare`. The sign-in asks only for `user-details.read`, so Cloudflare's consent screen asks for no access to anyone's Cloudflare accounts. Cloudflare does not say whether an email is confirmed, so a person's first Cloudflare sign-in sends a link to their email through the same sender as sign-in links. Opening it in the browser that signed in finishes the sign-in, and later Cloudflare sign-ins go straight in. Turning on `cloudflare` does not turn on `email` sign-in.

From the repository root, inspect the Alchemy plan. The deploy command builds the hosted viewer and applies that plan using the configured stage. Confirm that the account, domain and stage identify the intended deployment before applying it.

```sh
pnpm --filter @prddd/hosted run plan
pnpm --filter @prddd/hosted run deploy
```

Open `/docs/support/` on the configured domain to verify that users can reach your support contact. Sign in at the site root. On a fresh deployment, your personal workspace starts empty.

Before upgrading, [take a backup](/docs/backup-and-restore/). Keep the source revision with your backup so you can restore to the same database schema. Build the new revision and deploy to the same stage. Deploy applies outstanding D1 migrations. Each room applies its outstanding migrations when it next opens.
