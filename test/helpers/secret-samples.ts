/**
 * True-positive (`match`) and false-positive (`noMatch`) samples for every
 * built-in secret rule, keyed by rule id.
 *
 * Every sample is assembled from pieces at runtime so no file in this repo
 * contains a string that looks like a live credential to GitHub's push
 * protection. `test/secrets.test.ts` enforces that every rule in SECRET_RULES
 * has entries here and that each sample behaves as claimed.
 */

export interface RuleSamples {
  match: string[];
  noMatch: string[];
}

const rep = (chars: string, n: number) => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);
const MIXED = "aB3dE5gH7jK9mN1pQ";
const HEX = "0a1b2c3d4e5f6789";
const UUID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
/** The Bech32 alphabet in upper case, as age writes its secret keys. */
const BECH32_UPPER = "QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L";
/** Base64 as an Azure Storage account key uses it. */
const BASE64 = "aB3dE5gH7jK9mN1pQ+r/St0";
/**
 * The published key of the storage emulator's devstoreaccount1 account, put
 * together from parts: it is public and must not be reported.
 */
const AZURITE_KEY = [
  "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1",
  "OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K",
  "1SZFPTOtr/KBHBeksoGMGw==",
].join("");
/** The published key of the Cosmos DB emulator, the same on every computer. */
const COSMOS_EMULATOR_KEY = [
  "C2y6yDjf5/R+ob0N8A7Cgv30VRDJIWEH",
  "LM+4QDU5DE2nQ9nDuVTqobD4b8mGGyPM",
  "bIZnqyMsEcaGQy67XIw/Jw==",
].join("");
const GIT_SHA = "a1b2c3d4e5f67890123456789abcdef01234567";

export const RULE_SAMPLES: Record<string, RuleSamples> = {
  "private-key": {
    match: [`-----BEGIN ${"RSA"} PRIVATE KEY-----`, `-----BEGIN ${"OPENSSH"} PRIVATE KEY-----`],
    noMatch: [
      `-----BEGIN PUBLIC KEY-----`,
      `-----BEGIN ${"RSA"} PRIVATE KEY`,
      `-----BEGIN ${"rsa"} PRIVATE KEY-----`,
    ],
  },
  "aws-access-key": {
    match: [
      "Credential=" + "AKIA" + "Q7RW2ZX9LM4TB6YC" + "/20261206/us-west-2/s3/aws4_request","AKIA" + rep("Q7ZX2M4N", 16)],
    noMatch: [
      // the key ID in a presigned download link
      "https://files.s3.us-west-2.amazonaws.com/a.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=" + "AKIA" + "Q7RW2ZX9LM4TB6YC" + "%2F20261206%2Fus-west-2%2Fs3%2Faws4_request&X-Amz-Expires=604800","AKIA" + rep("Q7ZX2M4N", 15), "AKIB" + rep("Q7ZX2M4N", 16), UUID],
  },
  "aws-secret-key": {
    match: [
      "aws_secret_" + "access_key = " + rep("wJalrXUtnFEMI/K7MDENG+bPxRfiCY", 40),
      `"SecretAccessKey": "${rep("wJalrXUtnFEMI/K7MDENG+bPxRfiCY", 40)}",`,
    ],
    noMatch: [
      `checksum: ${rep("wJalrXUtnFEMI/K7MDENG+bPxRfiCY", 40)}`,
      "aws_secret_access_key = <your-secret-key>",
      "aws_secret_access_key = " + "x".repeat(40),
      UUID,
    ],
  },
  "github-token": {
    match: [
      "ghp" + "_" + rep(MIXED, 36),
      // stateless installation token: ghs_APPID_JWT
      "gh" + "s_" + "123456_" + rep(MIXED, 36) + "." + rep(MIXED + "-_", 300) + "." + rep(MIXED, 160),
    ],
    noMatch: [
      "gh" + "s_" + "123456_" + rep(MIXED, 36) + "." + rep(MIXED, 300),
      "ghp" + "_" + rep(MIXED, 35),
      "github_pat_" + rep(MIXED, 40),
      "glpat-" + rep(MIXED, 20),
      UUID,
    ],
  },
  "gitlab-token": {
    match: [
      "glp" + "at-" + rep(MIXED + "_-", 20),
      "glp" + "at-" + rep(MIXED + "_-", 27) + "." + rep("0a1b2c3d4", 9),
      ...["oas", "dt", "rt", "rtr", "cbt", "ptt", "ft", "imt", "agent", "wt", "soat", "ffct"].map((kind) => "gl" + kind + "-" + rep(MIXED, 20)),
      "gl" + "ptt-" + rep("3f9a1c7e5b", 40),
      "gl" + "rt-" + "t1_" + rep(MIXED, 27) + "." + rep("0a1b2c3d4", 9),
      "gl" + "cbt-" + "64_" + rep(MIXED, 20),
    ],
    noMatch: [
      "gitlab: " + "glpat-" + rep(MIXED, 19),
      "gitlab: " + "glpat-" + "x".repeat(20),
      "glft-container-with-a-long-class-name",
      "gldt-2026-01-02-release-notes-of-the-team",
      "glrt-" + "x".repeat(20),
      "glrt-" + rep(MIXED, 12),
      "aglrt-" + rep(MIXED, 20),
      UUID,
    ],
  },
  "anthropic-key": {
    match: ["sk-" + "ant-" + "api03-" + rep(MIXED, 40)],
    noMatch: ["sk-" + "ant-" + rep(MIXED, 20), "sk-" + "proj-" + rep(MIXED, 40), UUID],
  },
  "openai-key": {
    match: ["sk-" + "proj-" + rep(MIXED, 40)],
    noMatch: ["sk-" + "proj-" + rep(MIXED, 20), "sk-" + "ant-" + "api03-" + rep(MIXED, 40), UUID],
  },
  "google-api-key": {
    match: ["AIza" + rep(MIXED, 35)],
    noMatch: ["AIza" + rep(MIXED, 34), "AIzb" + rep(MIXED, 35), UUID],
  },
  "slack-token": {
    match: [
      "xox" + "b-" + "1234567890-" + rep(MIXED, 20),
      "xa" + "pp-" + "1-A" + rep("0B7C2D", 10) + "-" + "1234567890123-" + rep("3f9a1c7e5b", 64),
      "xoxe." + "xox" + "p-1-" + rep("0B7C2D", 160),
      "xoxe." + "xa" + "pp-" + "1-" + rep("0B7C2D", 160),
    ],
    noMatch: ["xox" + "b-" + "12345", "xox" + "b-" + "1234-" + "56789abcdefghijklmnop", "xoz" + "b-" + "1234567890-" + rep(MIXED, 20), "xapp-main-container-for-the-whole-page", UUID],
  },
  "slack-webhook": {
    match: [
      "https://" + "hooks.slack.com" + "/services/" + "T" + rep(MIXED, 10) + "/B" + rep(MIXED, 10) + "/" + rep(MIXED, 24),
      "https://" + "hooks.slack.com" + "/workflows/" + "T0AB1CD2E/A0AB1CD2E/" + "123456789012345678/" + rep(MIXED, 24),
      "https://" + "hooks.slack.com" + "/triggers/" + "T0AB1CD2E/" + "1234567890123/" + rep("3f9a1c7e5b", 32),
    ],
    noMatch: [
      "https://" + "hooks.slack.com" + "/workflows/" + "T0AB1CD2E/A0AB1CD2E",
      "https://" + "hooks.slack.com" + "/triggers/" + "...",
      "https://" + "hooks.slack.com" + "/services/" + "T" + rep(MIXED, 10) + "/B" + rep(MIXED, 10) + "/",
      "https://" + "hooks.example.com" + "/services/" + "T" + rep(MIXED, 10) + "/B" + rep(MIXED, 10) + "/" + rep(MIXED, 24),
      UUID,
    ],
  },
  "discord-webhook": {
    match: ["https://" + "discord.com" + "/api/webhooks/" + "123456789012345678/" + rep(MIXED + "_-", 68)],
    noMatch: [
      "https://" + "discord.com" + "/api/webhooks/" + "123456789012345678/" + rep(MIXED + "_-", 40),
      "https://" + "discord.com" + "/api/webhooks/" + "12345678/" + rep(MIXED + "_-", 68),
      UUID,
    ],
  },
  "stripe-key": {
    match: ["sk_" + "live_" + rep(MIXED, 24)],
    noMatch: ["sk_" + "test_" + rep(MIXED, 24), "sk_" + "live_" + rep(MIXED, 12), UUID],
  },
  "webhook-secret": {
    match: ["whs" + "ec_" + rep(MIXED, 32), "whs" + "ec_" + rep(MIXED + "+/", 43) + "=", `{"secret":"${"whs" + "ec_" + rep(MIXED, 32)}"}`],
    noMatch: [
      "whsec_" + "x".repeat(32), "whsec_" + rep(MIXED, 20), "whsec_...", "whsec_test_secret_for_the_local_listener",
      "whsec_" + "*".repeat(28) + "PzVt", "whsec_for_the_webhook_endpoint_of_the_shop", UUID,
    ],
  },
  "cloudflare-token": {
    match: ["cfk_" + rep(MIXED, 40), "cfut_" + rep(MIXED, 40), "cfat_" + rep(MIXED, 40), "v1" + ".0-" + rep("3f9a1c7e5b", 24) + "-" + rep("3f9a1c7e5b", 146)],
    noMatch: ["v1.0-" + rep("3f9a1c7e5b", 24) + "-" + rep("3f9a1c7e5b", 40), "v1.0-" + rep("3f9a1c7e5b", 40), "cfut_" + rep(MIXED, 39), "xcfut_" + rep(MIXED, 40), UUID],
  },
  "crates-io-token": {
    match: ["ci" + "o" + rep(MIXED, 32)],
    noMatch: [
      "ci" + "o" + rep(MIXED, 31),
      "ci" + "o" + rep(MIXED, 33),
      "x" + "ci" + "o" + rep(MIXED, 32),
      UUID,
    ],
  },
  "npm-token": {
    match: ["npm" + "_" + rep(MIXED, 36)],
    noMatch: ["npm" + "_" + rep(MIXED, 35), "pypi-" + rep(MIXED, 36), UUID],
  },
  "vault-token": {
    match: [
      "hv" + "s." + rep(MIXED, 24),
      "hv" + "b." + rep(MIXED, 24),
      "hv" + "r." + rep(MIXED, 24),
      '{"token":"' + "hv" + "s." + rep(MIXED, 24) + '"}',
      "VAULT_TOKEN=" + "hv" + "s." + rep(MIXED, 24),
      "Token is " + "hv" + "s." + rep(MIXED, 24) + ".",
    ],
    noMatch: [
      "hv" + "s." + rep(MIXED, 23),
      "hv" + "s.<random>",
      "hv" + "s.config.json",
      "hv" + "s.calculateHorizontalVerticalSync()",
      "hv" + "s.your-vault-token-goes-right-here",
      "x" + "hv" + "s." + rep(MIXED, 24),
      UUID,
    ],
  },
  "tailscale-key": {
    match: [
      "tskey-" + "api-" + rep("k123456CNTRL", 12) + "-" + rep(MIXED, 20),
      "tskey-" + "auth-" + rep("k123456CNTRL", 12) + "-" + rep(MIXED, 20),
      "tskey-" + "client-" + rep("k123456CNTRL", 12) + "-" + rep(MIXED, 20),
      "tskey-" + "scim-" + rep("k123456CNTRL", 12) + "-" + rep(MIXED, 20),
      "tskey-" + "webhook-" + rep("k123456CNTRL", 12) + "-" + rep(MIXED, 20),
      '{"key":"' + "tskey-" + "auth-" + rep("k123456CNTRL", 12) + "-" + rep(MIXED, 20) + '"}',
      "TS_AUTHKEY=" + "tskey-" + "auth-" + rep("k123456CNTRL", 12) + "-" + rep(MIXED, 20),
      "Key is " + "tskey-" + "auth-" + rep("k123456CNTRL", 12) + "-" + rep(MIXED, 20) + ".",
    ],
    noMatch: [
      "tskey-" + "auth",
      "tskey-" + "auth-xxxx",
      "tskey-" + "auth-" + "kubernetes-" + "operator-secret-name",
      "tskey-" + "other-" + rep("k123456CNTRL", 12) + "-" + rep(MIXED, 20),
      "x" + "tskey-" + "auth-" + rep("k123456CNTRL", 12) + "-" + rep(MIXED, 20),
      UUID,
    ],
  },
  "supabase-secret-key": {
    match: [
      "sb_" + "secret_" + rep(MIXED + "_-", 24),
      '{"key":"' + "sb_" + "secret_" + rep(MIXED, 20) + '"}',
      "SUPABASE_KEY=" + "sb_" + "secret_" + rep(MIXED, 24),
      "Key is " + "sb_" + "secret_" + rep(MIXED, 24) + ".",
    ],
    noMatch: [
      "sb_" + "publishable_" + rep(MIXED, 24),
      "sb_" + "secret_" + "xxx",
      "sb_" + "secret_" + rep(MIXED, 19),
      "sb_" + "secret_" + "key_for_the_local_project",
      "x" + "sb_" + "secret_" + rep(MIXED, 24),
      UUID,
    ],
  },
  "shopify-token": {
    match: [
      "shp" + "at_" + rep(MIXED, 24),
      "shp" + "pa_" + rep(MIXED, 24),
      '{"token":"' + "shp" + "at_" + rep(MIXED, 20) + '"}',
      "SHOPIFY_TOKEN=" + "shp" + "pa_" + rep(MIXED, 24),
      "Token is " + "shp" + "at_" + rep(MIXED, 24) + ".",
    ],
    noMatch: [
      "shp" + "at_" + rep(MIXED, 19),
      "shp" + "at_" + "x".repeat(24),
      "shp" + "at_" + "token_for_the_test_store",
      "x" + "shp" + "at_" + rep(MIXED, 24),
      UUID,
    ],
  },
  "azure-storage-key": {
    match: [
      "DefaultEndpointsProtocol=https;AccountName=myaccount;" + "Account" + "Key=" + rep(BASE64, 86) + "==;EndpointSuffix=core.windows.net",
      "Account" + "Key=" + rep(BASE64, 86) + "==",
    ],
    noMatch: [
      "Account" + "Key=" + rep(BASE64, 85) + "==",
      "Account" + "Key=" + rep(BASE64, 87) + "==",
      "AccountName=myAccountName;" + "Account" + "Key=myAccountKey",
      "Account" + "Key=<key>",
      "AccountName=devstoreaccount1;" + "Account" + "Key=" + AZURITE_KEY,
      "AccountEndpoint=https://localhost:8081/;" + "Account" + "Key=" + COSMOS_EMULATOR_KEY,
      `"accountKey": "${COSMOS_EMULATOR_KEY}"`,
      rep(BASE64, 86) + "==",
    ],
  },
  "connection-password": {
    match: [
      "Server=db.internal;User Id=sa;Password=" + rep(MIXED, 14) + ";",
      `"Default": "Server=db.internal;Database=shop;User Id=sa;Password=${rep(MIXED, 14)};Encrypt=True"`,
      `{"text":"\\"Default\\": \\"Server=db;Uid=app;Pwd=${rep(MIXED, 10)}\\""}`,
      "Driver={ODBC Driver 18 for SQL Server};Server=db;UID=app;PWD=" + rep(MIXED, 12),
      "Password=" + rep(MIXED, 12) + ";Server=db.internal;Database=shop",
      "Endpoint=sb://app.servicebus.windows.net/;SharedAccessKeyName=root;SharedAccessKey=" + rep(BASE64, 43) + "=",
      "Server=db; User Id=sa; Password = " + "Tr0ub4dor" + "&3xyz;",
    ],
    noMatch: [
      "Server=db;User Id=sa;Password=$DB_PASSWORD_2;",
      "Server=db;User Id=sa;Password=${DB_PASSWORD_2};",
      "Server=db;User Id=sa;Password={password1};",
      "Server=db;User Id=sa;Password=<your-password-1>;",
      "Server=db;User Id=sa;Password=your_password_1;",
      "Server=db;User Id=sa;Password=password;",
      "Server=db;User Id=sa;Password=*******;",
      "Server=db;Integrated Security=true;Encrypt=True",
      "a=1;password=e2.target.value;b=2",
      "a=1;password=decrypt2(input);b=2",
      "cd /srv; PWD=/srv/app2/current; export PWD",
      "if (!password) return;",
      "max_password=" + "a1b2c3" + ";size=3",
    ],
  },
  "named-secret": {
    match: [
      `"environment":[{"name":"API_TOKEN","value":"${rep(MIXED, 20)}"}]`,
      `{"text":"env:\\n  - name: DB_PASSWORD\\n    value: ${rep(MIXED, 14)}\\n"}`,
      `{"text":"  12\u2192  - name: DB_PASSWORD\\n  13\u2192    value: ${rep(MIXED, 14)}\\n"}`,
      `environment { name = "DB_PASSWORD", value = "${rep(MIXED, 14)}" }`,
      `<add key="ApiKey" value="${rep(MIXED, 20)}" />`,
      `<property name="db.password" value="${rep(MIXED, 12)}"/>`,
      `<password>${rep(MIXED, 12)}</password>`,
      `<string name="maps_api_key">${rep(MIXED, 20)}</string>`,
      `<entry key="smtp" name="access_token">${rep(MIXED, 20)}</entry>`,
    ],
    noMatch: [
      "- name: DB_PASSWORD\n  valueFrom: db2-credentials-k8s",
      "- name: DB_PASSWORD\n  value: $(DB_PASSWORD_2_FROM_VAULT)",
      "- name: DB_PASSWORD\n  value: ${DB_PASSWORD_2_FROM_VAULT}",
      "- name: DB_PASSWORD\n  value: prod-db-credentials-v2",
      "- name: DB_PASSWORD_FILE\n  value: " + rep(MIXED, 20),
      "- name: DB_PASSWORD\n\n\n  value: " + rep(MIXED, 20),
      "- name: DB_PASSWORD\n  other: 1\n- name: BUILD\n  value: " + rep(MIXED, 20),
      "- name: VAPID_PUBLIC_ACCESS_KEY\n  value: " + rep(MIXED, 20),
      `<input type="hidden" name="authenticity_token" value="${rep(MIXED, 40)}">`,
      `<input name="__RequestVerificationToken" type="hidden" value="${rep(MIXED, 40)}" />`,
      `<input name="_token" value="${rep(MIXED, 40)}">`,
      `<input name="csrfmiddlewaretoken" value="${rep(MIXED, 40)}">`,
      `<d:sync-token>${rep(MIXED, 20)}</d:sync-token>`,
      "<password>${env.MAVEN_PASSWORD_2}</password>",
      "<password>{" + rep(MIXED, 32) + "=}</password>",
      "<password>somepassword</password>",
      `<label name="password">Password2</label>`,
      "Map<Token>getTokensByUser2024(id)",
    ],
  },
  "age-secret-key": {
    match: ["AGE-" + "SECRET-KEY-1" + rep(BECH32_UPPER, 58)],
    noMatch: [
      "AGE-" + "SECRET-KEY-1" + rep(BECH32_UPPER, 57),
      "AGE-" + "SECRET-KEY-1" + rep(BECH32_UPPER, 57) + "B",
      "AGE-" + "SECRET-KEY-1" + "O" + rep(BECH32_UPPER, 57),
      "age" + "1" + rep(BECH32_UPPER.toLowerCase(), 58),
      UUID,
    ],
  },
  "twilio-key": {
    match: ["S" + "K" + rep("a1b2c3d4e5f6", 32)],
    noMatch: ["S" + "K" + rep("a1b2c3d4e5f6", 31), "A" + "C" + rep("a1b2c3d4e5f6", 32), GIT_SHA],
  },
  "telegram-bot-token": {
    match: ["123456789" + ":" + rep(MIXED + "_-", 35)],
    noMatch: ["123456789" + ":" + rep(MIXED + "_-", 34), "1234567" + ":" + rep(MIXED + "_-", 35), UUID],
  },
  jwt: {
    match: ["eyJ" + rep(MIXED, 20) + "." + "eyJ" + rep(MIXED, 30) + "." + rep(MIXED, 30)],
    noMatch: [
      "eyJ" + rep(MIXED, 20) + "." + "eyJ" + rep(MIXED, 30),
      "eyJ" + rep(MIXED, 5) + "." + "eyJ" + rep(MIXED, 30) + "." + rep(MIXED, 30),
      UUID,
    ],
  },
  "openrouter-key": {
    match: ["sk-" + "or-v1-" + rep("0a1b2c3d4e5f6789", 64)],
    noMatch: [
      "sk-" + "or-v1-" + rep("0a1b2c3d", 63),
      "sk-" + "or-v1-" + rep("0A1B2C3D4E5F6789", 64),
      "keys start with " + "sk-or-v1-" + " and are shown once",
      UUID,
    ],
  },
  "replicate-token": {
    match: ["r8" + "_" + rep(MIXED, 37)],
    noMatch: ["r8" + "_" + rep(MIXED, 29), "r8" + "_" + rep(MIXED, 38), "const r8_config = load(r8_model_version);", UUID],
  },
  "huggingface-token": {
    match: ["hf" + "_" + rep(MIXED, 34)],
    noMatch: [
      "from huggingface_hub import hf_hub_download",
      "hf" + "_" + rep(MIXED, 29),
      UUID,
    ],
  },
  "sendgrid-key": {
    match: ["SG" + "." + rep(MIXED + "_-", 22) + "." + rep(MIXED + "_-", 43)],
    noMatch: [
      "SG" + "." + rep(MIXED, 22) + "." + rep(MIXED, 20),
      "SG" + "." + rep(MIXED + "_-", 22) + "." + rep(MIXED + "_-", 44),
      "We moved the account to SG. Billing stays in the EU.",
      UUID,
    ],
  },
  "groq-key": {
    match: ["gsk" + "_" + rep(MIXED, 52)],
    noMatch: [
      `gsk_`,
      `gsk_${rep(MIXED, 39)}`,
      `gsk_client_config`,
    ],
  },
  "pypi-token": {
    match: ["pypi" + "-" + rep(MIXED, 85)],
    noMatch: ["pypi" + "-" + rep(MIXED, 84), "pypi-publish-helper", UUID],
    },
  "grafana-token": {
    match: ["glsa" + "_" + rep(MIXED, 32) + "_" + "0a1b2c3d", "glc" + "_" + rep(MIXED + "+/", 90) + "="],
    noMatch: [
      "glc" + "_" + rep(MIXED, 20), "glc_" + "x".repeat(40), "glc_create_context_for_the_window_of_the_player",
      "glsa" + "_" + rep(MIXED, 31) + "_" + "0a1b2c3d",
      "glsa" + "_" + rep(MIXED, 32) + "_" + "0a1b2c",
      UUID,
    ],
  },
  "rubygems-key": {
    match: [
      "rubygems" + "_" + rep(HEX, 48),
      ":rubygems_api_key: " + "rubygems" + "_" + rep(HEX, 48),
    ],
    noMatch: [
      "rubygems" + "_" + rep(HEX, 47),
      "rubygems" + "_" + rep(HEX, 49),
      "rubygems_api_key",
      "rubygems_mfa_required",
      rep(HEX, 40),
      UUID,
    ],
  },
  "doppler-token": {
    match: [
      "dp" + ".ct." + rep(MIXED, 40),
      "dp" + ".pt." + rep(MIXED, 41),
      "dp" + ".st." + rep(MIXED, 42),
      "dp" + ".st." + "prod-eu_1." + rep(MIXED, 43),
      "dp" + ".sa." + rep(MIXED, 44),
      "dp" + ".said." + rep(MIXED, 40),
      "dp" + ".scim." + rep(MIXED, 41),
      "dp" + ".audit." + rep(MIXED, 42),
    ],
    noMatch: [
      "dp" + ".ct." + rep(MIXED, 39),
      "dp" + ".ct." + rep(MIXED, 45),
      "dp" + ".xx." + rep(MIXED, 40),
      "x" + "dp" + ".ct." + rep(MIXED, 40),
      UUID,
    ],
  },
  "digitalocean-token": {
    match: ["dop_v1_" + rep("0a1b2c3d4e5f6789", 64), "doo_v1_" + rep("0a1b2c3d4e5f6789", 64), "dor_v1_" + rep("0a1b2c3d4e5f6789", 64)],
    noMatch: ["dop_v1_" + rep("0a1b2c3d4e5f6789", 63), "dox_v1_" + rep("0a1b2c3d4e5f6789", 64), rep("0a1b2c3d4e5f6789", 64)],
  },
  "sentry-token": {
    match: [
      "sntry" + "u_" + rep("0a1b2c3d4e5f6789", 64),
      "sntry" + "s_" + rep(BASE64, 150) + "=_" + rep(BASE64, 43),
      "sntry" + "m_" + rep(BASE64, 180) + "_" + rep(BASE64, 43),
      "sntry" + "c_" + rep(BASE64, 60) + "==_" + rep(BASE64, 43),
      "sntry" + "h_" + rep(MIXED + "_-", 43),
      "sntry" + "a_" + rep("0a1b2c3d4e5f6789", 64),
      "sntry" + "i_" + rep("0a1b2c3d4e5f6789", 64),
      '{\\"token\\":\\"' + "sntry" + "u_" + rep("0a1b2c3d4e5f6789", 64) + '\\"}',
      "SENTRY_AUTH_TOKEN=" + "sntry" + "s_" + rep(BASE64, 150) + "_" + rep(BASE64, 43),
      "token=" + "sntry" + "u_" + rep("0a1b2c3d4e5f6789", 64),
    ],
    noMatch: [
      "sntry" + "u_" + rep("0a1b2c3d4e5f6789", 63),
      "sntry" + "u_" + rep("0A1B2C3D4E5F6789", 64),
      "sntry" + "s_" + rep(BASE64, 150),
      "sntry" + "s_" + rep(BASE64, 150) + "_" + rep(BASE64, 42),
      "sntry" + "h_" + rep(MIXED + "_-", 42),
      "sntry" + "x_" + rep("0a1b2c3d4e5f6789", 64),
      "my" + "sntry" + "u_" + rep("0a1b2c3d4e5f6789", 64),
      UUID,
    ],
  },
  "curl-user-password": {
    match: [
      "curl -u " + "admin:" + rep(MIXED, 18) + " https://api.internal/v1/jobs",
      "Use `curl -u " + "admin:" + rep(MIXED, 18) + "`.",
    ],
    noMatch: [
      "curl -u admin https://api.internal/v1/jobs",
      "curl -u \"$USER:$PASS\" https://api.internal",
      "curl -u admin:<password> https://api.internal",
      "Use `curl -u user:password` or `curl -u USER:PASSWORD`.",
      UUID,
    ],
  },
  "basic-auth-header": {
    match: [
      "Authorization: " + "Basic " + Buffer.from("admin:" + rep(MIXED, 18)).toString("base64"),
      "curl -H 'authorization: basic " + Buffer.from("deploy:" + rep(MIXED, 17)).toString("base64") + "' https://api.internal",
    ],
    noMatch: [
      "Authorization: Basic <base64 of user:password>",
      "Authorization: Basic $CREDENTIALS",
      // the example of RFC 7617 and the pairs documentation uses
      "Authorization: Basic " + Buffer.from("Aladdin:open " + "sesame").toString("base64"),
      "Authorization: Basic " + Buffer.from("user:" + "password").toString("base64"),
      "Authorization: Basic " + Buffer.from("username:" + "password").toString("base64"),
      // base64, but not user:password
      "Authorization: Basic " + Buffer.from("no colon in this text!!!").toString("base64"),
      "Authorization: Basic " + Buffer.from("admin:").toString("base64"),
      "Authorization: Basic " + Buffer.from("admin:abc").toString("base64"),
      "Authorization: Basic " + Buffer.from("admin:<password>").toString("base64"),
      "Authorization: Basic " + Buffer.from([0x61, 0x3a, 0xff, 0xfe, 0x00, 0x01]).toString("base64"),
      // not base64 at all
      "Authorization: Basic " + rep(MIXED, 30),
      UUID,
    ],
  },
  "api-key-header": {
    match: ["X-API-Key: " + rep(MIXED, 32), "curl -H 'x-api-key: " + rep(MIXED, 32) + "' https://api.internal"],
    noMatch: ["X-API-Key: $API_KEY", "X-API-Key: <your key>", "X-API-Key: " + rep(MIXED, 19), UUID],
  },
  "command-password": {
    match: [
      "sshpass -p '" + rep(MIXED, 18) + "' ssh deploy@host",
      `gh secret set DEPLOY_PASSWORD --repo acme/shop --body "${rep(MIXED, 18)}"`,
      "gh secret set DEPLOY_PASSWORD -b " + rep(MIXED, 18),
      `echo "machine api.internal login deploy password ${rep(MIXED, 18)}" >> ~/.netrc`,
      "docker login -u deploy -p " + rep(MIXED, 18) + " registry.internal",
      "docker login --password=" + rep(MIXED, 18) + " registry.internal",
      "redis-cli -h cache.internal -a " + rep(MIXED, 18) + " ping",
      "mysqldump --user=app --password=" + rep(MIXED, 18) + " shop",
      "wget --user=admin --password=" + rep(MIXED, 18) + " https://files.internal/a",
      "mysql -u app -p" + rep(MIXED, 18) + " -h db.internal shop",
      "kubectl create secret generic db --from-literal=password=" + rep(MIXED, 18),
      "kubectl create secret generic api --from-literal API_TOKEN=" + rep(MIXED, 18),
      "aws configure set aws_secret_access_key " + rep(MIXED + "/+", 40),
      // the command after a prompt, sudo, env, a path, docker exec, a pipe or a quote
      "$ sudo mysql -uroot -p" + rep(MIXED, 18),
      "env LANG=C /usr/bin/mysqldump -u app -p" + rep(MIXED, 18) + " shop > dump.sql",
      "docker exec -i db mysql -uroot -p" + rep(MIXED, 18) + " shop < dump.sql",
      "cat dump.sql | mariadb -u app -p" + rep(MIXED, 18) + " shop",
      "cd /srv && redis-cli -a " + rep(MIXED, 18) + " ping",
      `{"command":"mysql -u app -p${rep(MIXED, 18)} shop"}`,
      "ssh db 'mysqldump -u app -p" + rep(MIXED, 18) + " shop'",
      "        run: mysql -h 127.0.0.1 -uroot -p" + rep(MIXED, 18) + " < schema.sql",
      "  - redis-cli -a " + rep(MIXED, 18) + " flushall",
      "RUN mysql -uroot -p" + rep(MIXED, 18) + " < /docker-entrypoint-initdb.d/init.sql",
      "Run `mysql -uroot -p" + rep(MIXED, 18) + "` to open it.",
      "echo '" + rep(MIXED, 12) + "' | sudo -S apt update",
      "echo " + rep(MIXED, 12) + " | sudo -k -S true",
      'echo -n "' + rep(MIXED, 20) + '" | docker login registry.internal -u deploy --password-stdin',
      "echo " + rep(MIXED, 20) + " | sudo podman login --password-stdin -u deploy registry.internal",
      `{"command":"echo '${rep(MIXED, 12)}' | sudo -S systemctl restart app"}`,
    ],
    noMatch: [
      "docker login -u deploy -p \"$REGISTRY_PASSWORD\" registry.internal",
      "docker login -u deploy --password-stdin registry.internal",
      "sshpass -p <password> ssh deploy@host",
      // what to fill in, in capitals (also in Turkish), and a backtick that ends the command in Markdown
      "Run `mysql -pSECRET`, then `mysql -uroot -p\u015e\u0130FREN\u0130Z`.",
      "wget --password=YOUR_PASS https://files.internal/a",
      "Use `mysql -pabcde`.",
      "echo \"$PASSWORD\" | docker login -u deploy --password-stdin registry.internal",
      "echo ${{ secrets.TOKEN }} | docker login ghcr.io -u deploy --password-stdin",
      "echo $SUDO_PASS | sudo -S apt update",
      "echo <password> | sudo -S apt update",
      "echo PASSWORD | sudo -S apt update",
      "echo deb-package-list | sudo tee /etc/apt/sources.list.d/a.list",
      "echo something-long | sudo -u postgres psql",
      "echo login-finished | grep docker; docker login --password-stdin",
      "mysql --password",
      `gh secret set DEPLOY_PASSWORD --body "$DEPLOY_PASSWORD"`,
      "gh secret set DEPLOY_PASSWORD < password2.txt",
      `gh secret set DEPLOY_PASSWORD --body "<password>"`,
      "machine github.com login $GITHUB_TOKEN password x-oauth-basic",
      "machine api.internal login me password ${NETRC_PASSWORD}",
      "each machine needs a login and a password that is long",
      // the name is a word of another command, not the command
      "docker run --name mariadb -p127.0.0.1:3306:3306 mariadb:11",
      "docker run -d --name mysql -p3306:3306 mysql:8",
      "tar xf mysql.tgz && install -preserve-context a b",
      "gcc mysql.c -pthread -o mysql-client",
      "cp mysql.cnf /etc/mysql/conf.d/ -preserve=mode",
      "docker run --name redis-cli -a123456789 redis:7",
      "docker run --name redis-cli -p 6379:6379 -a redis:7-alpine-" + rep(MIXED, 4),
      "helm install kubectl-proxy --from-literal=password=" + rep(MIXED, 18),
      // the flag belongs to the next command
      "mysql shop < dump.sql; rsync -progress=" + rep(MIXED, 18) + " a b",
      "mysql -u app shop | grep -pattern_" + rep(MIXED, 12),
      "git commit -m 'mysql -password docs'",
      "systemctl status mysql -pager=less",
      "docker run -d --name mysql -p13306:3306 -e TZ=UTC mysql:8",
      "mysql -u app -p shop_database",
      "mysql -u app -P 3306000 -h db.internal",
      "mysql --port=3306000 --protocol=tcp_only",
      "kubectl create configmap app --from-literal=region=" + rep(MIXED, 18),
      "kubectl create secret generic db --from-literal=password=$DB_PASSWORD",
      "kubectl create secret generic aws --from-literal=secret_key=[AWS_SECRET_ACCESS_KEY]",
      "aws configure set region eu-central-1",
      "aws configure set aws_secret_access_key <your secret key>",
      "redis-cli -a",
      UUID,
    ],
  },
  "url-query-secret": {
    match: [
      "curl 'https://api.internal/v1/jobs?api_key=" + rep(MIXED, 32) + "&page=2'",
      "GET https://api.internal/v1/me?fields=id&access_token=" + rep(MIXED, 40),
      `{"url":"https://hooks.internal/in?token=${rep(MIXED, 24)}"}`,
      "jdbc:postgresql://db.internal/shop?user=app&password=" + rep(MIXED, 18),
      "https://firebasestorage.googleapis.com/v0/b/app.appspot.com/o?access_token=" + rep(MIXED, 40),
    ],
    noMatch: [
      "https://api.internal/v1/jobs?api_key=$API_KEY",
      "https://api.internal/v1/jobs?api_key=${API_KEY}&page=2",
      "https://api.internal/v1/jobs?api_key=<your-api-key>",
      "https://api.internal/v1/jobs?api_key=YOUR_API_KEY_GOES_HERE",
      "https://api.internal/v1/jobs?token=" + rep(MIXED, 15),
      "https://example.com/search?q=" + rep(MIXED, 32) + "&page=2",
      "https://example.com/reset?token_type=bearer_token_for_users",
      "https://example.com/list?page_token=" + rep(MIXED, 32),
      "https://example.com/docs?tokenizer=" + rep(MIXED, 32),
      "https://example.com/a?id=" + UUID,
      "https://firebasestorage.googleapis.com/v0/b/app.appspot.com/o/img%2Fa.svg?alt=media&token=" + UUID,
      "see token=" + rep(MIXED, 32) + " in the notes",
      "https://example.com/watch?v=dQw4w9WgXcQ&list=" + rep(MIXED, 32),
    ],
  },
  "bearer-token": {
    match: ["Authorization: " + "Bearer " + rep(MIXED + "._~", 40), "http GET api.internal 'Authorization:" + "Token " + rep(MIXED, 40) + "'"],
    noMatch: [
      "Authorization: Bearer $TOKEN",
      "Authorization: Bearer <token>",
      "Authorization: Basic " + rep(MIXED, 30),
      UUID,
    ],
  },
  "url-credentials": {
    match: [
      "postgres://app:$" + rep("aB3xY7", 12) + "@db.internal/app",
      "DATABASE_URL=" + "postgres://" + "admin:" + rep(MIXED, 12) + "@" + "db.internal:5432/app",
      // only the bare word is documentation; anything added to it is a password
      "postgres://" + "app:" + "password123" + "@" + "db.internal/shop",
      "redis://" + "default:" + "passwordpassword" + "@" + "cache:6379",
      // the user name as password is only a harmless default on this computer
      "postgres://" + "postgres:" + "postgres" + "@" + "db.internal/shop",
      "postgres://" + "postgres:" + "postgres" + "@" + "localhost.db.internal/shop",
      "postgres://" + "postgres:" + "postgres1" + "@" + "localhost/shop",
      "postgres://" + "app:" + rep(MIXED, 12) + "@" + "localhost/shop",
    ],
    noMatch: [
      "psql postgresql://$DB_USER:$DB_PASSWORD@localhost:$DB_PORT/$DB_NAME",
      '{"args": ["-c", "npx pkg --dsn \\"postgresql://$POSTGRES_USER:$POSTGRES_PASSWORD@db.internal:5432/app\\""]}',
      "mysql://root:$$MYSQL_ROOT_PASSWORD@db:3306/app",
      "redis://app:$redis_password@cache.internal:6379",
      "postgres://" + "user:" + "password" + "@" + "localhost:5432/app",
      "postgresql://" + "postgres:" + "postgres" + "@" + "localhost:5432/app",
      "postgres://" + "invalid:" + "invalid" + "@" + "127.0.0.1:5432/app",
      "mysql://" + "root:" + "PASSWORD" + "@" + "db.internal/shop",
      "amqp://" + "guest:" + "passwd" + "@" + "rabbit:5672",
      "https://" + "admin@" + "example.com/path",
      "https://" + "USERNAME:" + "PERSONAL_ACCESS_TOKEN" + "@" + "github.com/org/repo",
      "postgres://" + "admin:" + rep(MIXED, 4) + "@" + "db.internal:5432/app",
      UUID,
    ],
  },
  "generic-secret": {
    match: [
      `const apiKey = "${rep(MIXED, 32)}";`,
      `"client_secret": "${rep(MIXED, 24)}"`,
      // a name that ends in "name", "header" or "path" does not excuse a key-shaped value,
      // and the word must end the name
      `secret_name = "${rep(MIXED, 24)}"`,
      `TOKEN_HEADER = "${rep(MIXED, 32)}"`,
      `NAME_SECRET = "correct-horse-battery-staple"`,
      `HEADER_TOKEN = "x-upstream-auth-token"`,
      `api_key_name = "sk-live-abcd1234efgh5678"`,
      `client_secret = "words-only-but-a-real-secret"`,
      `secret_env = "prod_db_pass_2026"`,
      // one word of the name in the value is not a repetition, and a key-shaped value never is
      `client_secret = "my-very-long-secret-phrase"`,
      `password = "correct.horse.battery.password"`,
      `new_access_token = "new-access-token-${rep(MIXED, 12)}"`,
      `TOKENIZER_PATH = "${rep(MIXED, 32)}"`,
      `session_token = "acme.dev/${rep(MIXED, 24)}"`,
      `session_token = "{tenant}${rep(MIXED, 24)}"`,
      // the same kinds of value, where the name does not say that it only points at one
      `password = "MasterPasswordEntry"`,
      `password_policy = "${rep(MIXED, 24)}"`,
      `passwordTag = "qWmRtZkPvXbNsLdFgH"`,
      `existingSecret: "${rep(MIXED, 24)}"`,
      `license_secret = "QKZD-XMTX-TRWW-HPLB"`,
      `"Encryption password": "krypteringspassord"`,
      `password = "$(${rep(MIXED, 20)}"`,
      `password = "${"\u043f\u0430\u0440\u043e\u043b\u044c"}${rep(MIXED, 14)}"`,
    ],
    noMatch: [
      // the name of a header, a variable or a stored secret, or a path to one
      `const SECRET_KEY_HEADER = "x-secret-key-name";`,
      `secret_name = "prod/db/primary-credentials"`,
      `"tokenHeader": "x-upstream-auth-token"`,
      `password_file: "/run/secrets/database-password"`,
      `token_path = "secret/data/prod/deploy-token"`,
      `secretRef: "kube-system/registry-pull-secret"`,
      `SECRET_LABEL="app.kubernetes.io/managed-by"`,
      `apiKey = "your_api_key_goes_here"`,
      `token = '\${SECRET_FROM_VAULT_NAME}'`,
      `"apiKeyHelper": "/usr/local/bin/fetch-anthropic-key.sh"`,
      // constants and message ids that repeat their name
      `changePassword: 'label.change-password',`,
      `LLM_TOKEN_COUNT_PROMPT = "llm.token_count.prompt"`,
      `COOKIE_NAME_WEBAPP_ACCESS_TOKEN = "webapp_access_token"`,
      `"refresh_token": "test-refresh-token"`,
      `"token-counting-2024-11-01": "token-counting-2024-11-01"`,
      // a translation in a script without spaces
      `"incorrect-password": "${"\u0e23\u0e2b\u0e31\u0e2a\u0e1c\u0e48\u0e32\u0e19\u0e44\u0e21\u0e48\u0e16\u0e39\u0e01\u0e15\u0e49\u0e2d\u0e07"}"`,
      `"no-api-keys": "API${"\u30ad\u30fc\u306f\u307e\u3060\u4f5c\u6210\u3055\u308c\u3066\u3044\u307e\u305b\u3093\u3002"}"`,
      // names of resources, digests, references and strings that code puts together
      `OPENAI_API_KEY = "arn:aws:secretsmanager:eu-west-1:111122223333:secret:openai-api-key-AbCdEf"`,
      `TOKEN_TYPE_URI_JWT = "urn:ietf:params:oauth:token-type:jwt"`,
      `"secretstorage-3.5.0.tar.gz": "sha256:${rep(HEX, 64)}"`,
      `password: "op://Private/database/password"`,
      `password: "#{SecureRandom.hex(16)}aA1!"`,
      `"tokenizer_class": "LlamaTokenizerFast"`,
      `token_type = "email_code_login"`,
      `"output_cost_per_token": "output_cost_per_million_tokens"`,
      `github_token = "gh[a-z]_[A-Za-z0-9]{36}"`,
      `SSH_TOKEN_SETTING = "acme.dev/rac/ssh-token"`,
      `ACCESS_TOKEN_KEY = "oauth_provider:{client_id}:access_token:{token}"`,
      // Helm, Terraform, Android, .NET and translations: the name of a secret, of a policy, of a part of a screen
      `existingSecretPasswordKey: "etcd-root-password"`,
      `auth.existingSecret="certificates-tls-secret"`,
      `password_policy = "mysql-update-policy"`,
      `passwordFieldTestTag = "MasterPasswordEntry"`,
      `AntiforgeryTokenFieldName = "__RequestVerificationToken"`,
      `FieldAWSSecretAccessKeyWO = "aws_secret_access_key_wo"`,
      `TypeTokenBoundCIDRs = "token_bound_cidrs"`,
      `secrets: "UPLOAD-KEYSTORE-PASSWORD,SLACK-WEBHOOK-TEAM"`,
      `SECRET_NAMES: 'COPILOT_PAT_0,COPILOT_PAT_1,GITHUB_TOKEN'`,
      `KEYSTORE_PASSWORD="$(<$\{KEYSTORE_PASSWORD_FILE})"`,
      `"password": "[%key:common::config_flow::data::password%]"`,
      `"Encryption password": "Krypteringspassord"`,
      UUID,
    ],
  },
  "config-secret": {
    match: [
      "password: " + rep(MIXED, 20),
      "//registry.npmjs.org/:_authToken=" + UUID,
      `curl -H "apikey: ${UUID}" https://example.com`,
      "the password is in the file, password: " + rep(MIXED, 20) + " for staging",
      "  db_password: " + rep(HEX, 32) + "  # rotate in May",
      "client_secret = " + rep(MIXED, 24),
      "client_secret = x7f3k9q2m4.p8w5z1n6.t3r7b9c2",
      "spring.datasource.password=" + rep(MIXED, 18),
      "- api_key: " + rep(MIXED, 32),
      "'auth-token': " + UUID,
      "  14\u2192  token: " + rep(MIXED, 20),
      "+  secretKey: " + rep(MIXED, 20),
      `{"text":"db:\\n  password: ${rep(MIXED, 20)}\\n  port: 5432"}`,
    ],
    noMatch: [
      "password: correct-horse-battery-2",
      "password: ${DB_PASSWORD_V2_LONG}",
      "token: $(cat /run/secrets/token1)",
      "secret: prod-db-credentials-v2",
      "api_key: YOUR_API_KEY_2026_HERE",
      "api_key_secret: E2B_API_KEY_PROD",
      "token: getTokenFromVault2(name)",
      "private_key: /etc/ssl/private/server1.key",
      "private_key: certs/server-2026.key",
      "public_key: " + rep(MIXED, 40),
      "secret_name = app_config.DATABASE_SECRET_V2_NAME",
      "clientSecret = stripe3DSData.paymentIntent.clientSecret",
      "api_token: abcdefghijklmno1234",
      "private_key_secret = app_config.DATABASE_V2_PRIVATE_KEY",
      "'/callback#access_token=first-token2&refresh_token=" + rep(MIXED, 20) + "&type=x'",
      "next_page_token: " + rep(MIXED, 40),
      "csrf_token: " + rep(MIXED, 40),
      "token: " + rep(MIXED, 20) + ",",
      "max_token: 200000000000000000",
      "secret: https://example.com/docs/v1/secrets",
      "secretName: " + rep(MIXED, 20),
      "password: op://Private/db2/password",
    ],
  },
  "env-secret": {
    match: [
      "DB_PASSWORD=" + "Tr0ub4dor" + "&3xyz",
      "export STRIPE_WEBHOOK_SECRET=" + "wh" + "sec_" + rep(MIXED, 24),
      "docker run -e POSTGRES_PASSWORD=" + rep(MIXED, 14) + " postgres:16",
      "- APP_TOKEN=" + rep(HEX, 32),
      `"command":"export API_KEY=${rep(MIXED, 20)}\\nnpm start"`,
      `"text":"first line\\nMAIL_PASSWORD=${rep(MIXED, 16)}\\nlast line"`,
      "SECRET_KEY_BASE=" + rep(HEX, 128),
      "JWT_SECRET_OLD=" + rep(MIXED, 20),
      "MYSQL_PWD=" + rep(MIXED, 12),
      "SERVICE_TOKEN=" + UUID,
      "setenv API_TOKEN " + rep(MIXED, 20),
      `set -gx DB_PASSWORD '${rep(MIXED, 14)}'`,
      "ENV API_TOKEN " + rep(MIXED, 20),
      "LICENSE_KEY=" + "QK7D-2M9X-" + "TR4W-8HPL",
      "`ADMIN_PASSWORD=" + rep(MIXED, 16) + "`",
    ],
    noMatch: [
      "TOKEN=$GITHUB_TOKEN_2026",
      "setenv API_TOKEN $GITHUB_TOKEN_2026",
      "ENV API_TOKEN ${GITHUB_TOKEN_2026}",
      "ENV API_TOKEN node-modules-v2",
      "the API_TOKEN " + rep(MIXED, 20) + " expired",
      "set -e API_TOKEN",
      "ENV PATH_TO_KEYS " + rep(MIXED, 20),
      "DB_PASSWORD=${DB_PASSWORD_V2}",
      "API_TOKEN=$(op read op://dev/api2/token)",
      "API_KEY=<your-api-key-1>",
      "API_KEY=your_api_key_2026",
      "APP_TOKEN=abc123def456ghi789",
      "STRIPE_SECRET=whsec_k3J9...",
      "APP_SECRET=xxx-xxx-xxx-1",
      "DB_PASSWORD=/run/secrets/db_password_1",
      "SSH_KEY=~/.ssh/id_ed25519",
      "TLS_KEY=certs/server1.key",
      "API_KEY=https://example.com/docs/v1/api-key",
      "DB_PASSWORD=op://Private/db2/password",
      "DB_SECRET=arn:aws:secretsmanager:eu-west-1:111122223333:secret:db",
      "TOKEN_LIMIT=200000000000",
      "MAX_TOKEN=200000000000",
      "TOKENIZER_MODEL=cl100k_base_v2_large",
      "SECRET_NAME=prod-db-2026-primary1a2b",
      "CACHE_KEY=" + rep(HEX, 40),
      "RESTORE_KEY=node-modules-v2-linux",
      "VAPID_PUBLIC_KEY=" + rep(MIXED, 40),
      "STRIPE_PUBLISHABLE_KEY=pk_" + rep(MIXED, 24),
      "NEXT_PUBLIC_MAP_TOKEN=pk." + rep(MIXED, 24),
      "GITHUB_TOKEN=process.env.GITHUB_TOKEN_2",
      "APP_TOKEN=createToken2Sha256(user)",
      "DB_PASSWORD=correct-horse-battery",
      "if [ $TOKEN==" + rep(MIXED, 16) + " ]",
      "const token=" + rep(MIXED, 16),
      "MONKEY=" + rep(MIXED, 16),
      UUID,
    ],
  },
};

/** First true-positive sample of a rule, for tests that need one fake token. */
export const samples: Record<string, string> = Object.fromEntries(
  Object.entries(RULE_SAMPLES).map(([id, entry]) => [id, entry.match[0]!]),
);
