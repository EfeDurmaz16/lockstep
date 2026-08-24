import type { SemanticDomain } from "./semantic.js";

export interface DeclaredVendor {
  id: string;
  npm: string;
  specUrl: string;
  domain: SemanticDomain;
  skipReason?: string;
}

export const SEMANTIC_SKIPPED: DeclaredVendor[] = [
  {
    id: "linear",
    npm: "@linear/sdk",
    specUrl: "",
    domain: "devtools",
    skipReason: "no public REST OpenAPI; Linear is GraphQL-only. The SDL now compiles to IR (src/graphql.ts) but not to a kit, so there is still nothing to audit a published client against",
  },
  {
    id: "shopify",
    npm: "@shopify/admin-api-client",
    specUrl: "",
    domain: "commerce",
    skipReason: "no official bundled OpenAPI; REST Admin is deprecated toward GraphQL. Its SDL would compile to IR but not to a kit",
  },
];

export const SEMANTIC_VENDORS: DeclaredVendor[] = [
  { id: "adyen", npm: "@adyen/api-library", specUrl: "https://raw.githubusercontent.com/Adyen/adyen-openapi/main/json/CheckoutService-v71.json", domain: "payments" },
  { id: "anthropic", npm: "@anthropic-ai/sdk", specUrl: "https://raw.githubusercontent.com/anthropics/anthropic-sdk-typescript/main/.stats.yml", domain: "AI" },
  { id: "asana", npm: "asana", specUrl: "https://raw.githubusercontent.com/Asana/openapi/master/defs/asana_oas.yaml", domain: "other" },
  { id: "assemblyai", npm: "assemblyai", specUrl: "https://www.assemblyai.com/docs/openapi.json", domain: "AI" },
  { id: "auth0", npm: "auth0", specUrl: "https://auth0.com/docs/oas/management/v2/management-api-oas.json", domain: "other" },
  { id: "box", npm: "box-typescript-sdk-gen", specUrl: "https://raw.githubusercontent.com/box/box-openapi/main/openapi.json", domain: "data" },
  { id: "clerk", npm: "@clerk/backend", specUrl: "https://raw.githubusercontent.com/clerk/openapi-specs/main/bapi/2021-02-05.yml", domain: "other" },
  { id: "cloudflare", npm: "cloudflare", specUrl: "https://raw.githubusercontent.com/cloudflare/api-schemas/main/openapi.json", domain: "infrastructure" },
  { id: "digitalocean", npm: "@digitalocean/dots", specUrl: "https://api-engineering.nyc3.digitaloceanspaces.com/spec-ci/DigitalOcean-public.v2.yaml", domain: "infrastructure" },
  { id: "elevenlabs", npm: "@elevenlabs/elevenlabs-js", specUrl: "https://api.elevenlabs.io/openapi.json", domain: "AI" },
  { id: "github", npm: "@octokit/rest", specUrl: "https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json", domain: "devtools" },
  { id: "gitlab", npm: "@gitbeaker/rest", specUrl: "https://gitlab.com/gitlab-org/gitlab/-/raw/master/doc/api/openapi/openapi_v3.yaml", domain: "devtools" },
  { id: "intercom", npm: "intercom-client", specUrl: "https://raw.githubusercontent.com/intercom/Intercom-OpenAPI/main/descriptions/2.16/api.intercom.io.yaml", domain: "communications" },
  { id: "mailchimp", npm: "@mailchimp/mailchimp_marketing", specUrl: "https://api.mailchimp.com/schema/3.0/Swagger.json", domain: "communications" },
  { id: "notion", npm: "@notionhq/client", specUrl: "https://developers.notion.com/openapi.json", domain: "data" },
  { id: "openai", npm: "openai", specUrl: "https://raw.githubusercontent.com/openai/openai-openapi/master/openapi.yaml", domain: "AI" },
  { id: "pagerduty", npm: "@pagerduty/pdjs", specUrl: "https://raw.githubusercontent.com/PagerDuty/api-schema/main/reference/REST/openapiv3.json", domain: "other" },
  { id: "paypal", npm: "@paypal/paypal-server-sdk", specUrl: "https://raw.githubusercontent.com/paypal/paypal-rest-api-specifications/main/openapi/checkout_orders_v2.json", domain: "payments" },
  { id: "plaid", npm: "plaid", specUrl: "https://raw.githubusercontent.com/plaid/plaid-openapi/master/2020-09-14.yml", domain: "data" },
  { id: "polar", npm: "@polar-sh/sdk", specUrl: "https://polar.sh/docs/openapi/2026-10.openapi.json", domain: "payments" },
  { id: "replicate", npm: "replicate", specUrl: "https://api.replicate.com/openapi.json", domain: "AI" },
  { id: "resend", npm: "resend", specUrl: "https://raw.githubusercontent.com/resend/resend-openapi/main/resend.yaml", domain: "communications" },
  { id: "sendgrid", npm: "@sendgrid/client", specUrl: "https://raw.githubusercontent.com/twilio/sendgrid-oai/main/spec/json/tsg_mail_v3.json", domain: "communications" },
  { id: "slack", npm: "@slack/web-api", specUrl: "https://raw.githubusercontent.com/slackapi/slack-api-specs/master/web-api/slack_web_openapi_v2.json", domain: "communications" },
  { id: "square", npm: "square", specUrl: "https://raw.githubusercontent.com/square/connect-api-specification/master/api.json", domain: "payments" },
  { id: "stripe", npm: "stripe", specUrl: "https://raw.githubusercontent.com/stripe/openapi/master/latest/openapi.spec3.json", domain: "payments" },
  { id: "twilio", npm: "twilio", specUrl: "https://raw.githubusercontent.com/twilio/twilio-oai/main/spec/json/twilio_api_v2010.json", domain: "communications" },
  { id: "vercel", npm: "@vercel/sdk", specUrl: "https://openapi.vercel.sh/", domain: "infrastructure" },
  { id: "workos", npm: "@workos-inc/node", specUrl: "https://raw.githubusercontent.com/workos/openapi-spec/main/spec/open-api-spec.yaml", domain: "other" },
  { id: "zendesk", npm: "node-zendesk", specUrl: "https://developer.zendesk.com/zendesk/oas.yaml", domain: "other" },
];
