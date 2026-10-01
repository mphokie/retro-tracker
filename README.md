# Retro Inventory

A private inventory for retro consoles, computers, peripherals, and software. Uses the same responsive collection layout and architecture as `vinyl-tracker`: React + TypeScript + Vite, Cognito sign-in, API Gateway, Lambda, DynamoDB, and an S3/CloudFront site provisioned by AWS CDK.

Track hardware and software separately, with collection and wishlist views, search, category/platform filters, and sorting by name, maker, year, or date added. Each physical copy can have its own entry and serial number.

Entries include name, platform, manufacturer/publisher, release year, hardware type or software media, cosmetic condition, working status, serial/catalog number, region, storage location, included items, notes, and a photo. Changing category resets the type/media selection to a valid default. Photos accept JPEG, PNG, or WebP up to 15 MB and are resized to JPEG with a maximum encoded size of 240 KB.

## Run locally

Requires Node.js 22.12+ and npm.

```sh
npm ci
npm run dev
```

Open http://localhost:5173. Without `public/config.json`, development mode shows clearly labeled sample data. Preview changes live in memory and disappear on refresh. Deploy and connect AWS for persistent storage. Production builds require valid configuration and never silently show sample data.

```sh
npm run build
npm test
npm run synth
```

Build before running infrastructure tests; they package `dist/`. Tests cover inventory validation, owner isolation, pagination, images, table import/export, and infrastructure for all environments.

## AWS deployment

```sh
npx cdk bootstrap aws://YOUR_ACCOUNT_ID/us-east-1 --profile YOUR_PROFILE
npm run deploy:dev -- --profile YOUR_PROFILE
```

Also available: `deploy:test` and `deploy:prod`. Stacks are named `RetroInventory-dev`, `RetroInventory-test`, and `RetroInventory-prod`, each with its own database and users. Dev and test use their generated CloudFront address. Prod uses `https://retro.mphokie.com`. Deployment creates billable AWS resources.

For prod, reference the existing public `mphokie.com` Route53 hosted zone in the deployment account and use `us-east-1` for the CloudFront certificate:

```sh
npm run deploy:prod -- --profile YOUR_PROFILE -c hostedZoneId=YOUR_MPHOKIE_COM_ZONE_ID
```

Prod creates a DNS-validated ACM certificate and Route53 A/AAAA aliases pointing `retro.mphokie.com` to CloudFront. It uses the domain for the `SiteUrl` output and API CORS origin. It does not create or replace the parent hosted zone. Dev and test ignore the hosted zone context and create no DNS records or certificates. Pass the same hosted zone context when synthesizing, diffing, or redeploying prod.

Outputs include `SiteUrl`, `ApiUrl`, `UserPoolId`, `UserPoolClientId`, and `ApiLogGroupName`. The deployment publishes the frontend and generated `config.json`. Table, user pool, and site bucket are retained on stack deletion; DynamoDB point-in-time recovery is enabled.

Public registration is disabled. Invite yourself using the Cognito console or:

```sh
aws cognito-idp admin-create-user --region us-east-1 --profile YOUR_PROFILE --user-pool-id USER_POOL_ID --username YOUR_EMAIL --user-attributes Name=email,Value=YOUR_EMAIL Name=email_verified,Value=true --desired-delivery-mediums EMAIL
```

Sign in with the temporary password; the app prompts for a permanent password. Email password resets are supported. Each user has their own inventory.

To develop against AWS, create the ignored `public/config.json` from stack outputs:

```json
{
  "apiUrl": "https://YOUR_API.execute-api.us-east-1.amazonaws.com",
  "userPoolId": "us-east-1_YOUR_POOL",
  "userPoolClientId": "YOUR_CLIENT_ID"
}
```

The API permits the deployed site and `http://localhost:5173`. These configuration values are public identifiers, not credentials.

## Data and operations

The `/items` API supports paginated GET and POST; `/items/{id}` supports PUT and DELETE. Every route requires a Cognito JWT. Ownership comes from the verified token and the table uses `owner` + `id` keys. Updates use last-write-wins behavior. Photos are stored with item metadata. No offline synchronization or online artwork lookup is provided.

Export/import tools use DynamoDB AttributeValue JSON and require an explicit AWS profile:

```sh
mkdir exports
npm run export:table -- --table SOURCE_TABLE --profile YOUR_PROFILE --output exports/items.json --region us-east-1
npm run import:table -- --table DESTINATION_TABLE --profile YOUR_PROFILE --input exports/items.json --region us-east-1
```

Use `--owner DESTINATION_COGNITO_SUB` on import to assign all imported items to a destination user. Imports replace matching keys and are not transactional. Export refuses to overwrite files; avoid concurrent edits if you need a stable migration copy. Vinyl entries have a different schema and cannot be directly used as inventory entries.

Source layout: `src/` frontend and shared validation, `backend/` API Lambda, `infra/` CDK stacks, `scripts/` import/export utilities, and `tests/` automated checks.
