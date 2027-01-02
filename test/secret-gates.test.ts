import assert from "node:assert/strict";
import { test } from "node:test";
import { JOINED_RULES, SECRET_RULES } from "../src/archive/secrets.js";
import { RULE_SAMPLES as SAMPLES } from "./helpers/secret-samples.js";

// A gate that says no where its rule matches would hide a secret without a word.
// Pieces of what each rule looks for, put together at random.
const VALUES = ["a1B2c3D4e5F6g7H8", "kQ7wR2tY9uI4oP6sZx9", "pa55-w0rd_x", "x/y z", "$VAR", "\\", "é1ſKabcdefghijk"];
const MARKS = ["\"", "'", "`", "\\\"", "=", ":", " = ", ": ", " ", "\n", ";", "|", "-", ".", "_", "/", "ab", "x".repeat(70)];
const PIECES: Record<string, string[]> = {
  "generic-secret": ["password", "api_key", "API-KEY", "secret", "SECRET", "ToKen", "paſſword", "toKen", "private-key", "passwd", "=", "\"", "\""],
  "url-credentials": ["http", "postgres", "://", "://", "://user:", "user", ":", "@", "@", "host.com"],
  "command-password": ["WITH PASSWORD ", "role app password ", "IDENTIFIED BY ", "mysql -u root", "mysqldump", "mariadb", " -p", " -a ", "redis-cli", "sshpass", "docker login", "aws configure set aws_secret_access_key ",
    "kubectl create secret generic x", " --from-literal=token=", " --password=", "gh secret set X", " --body ", " -b ", " --token ", " --client-secret ", " --api-key ", "machine h login u password ", "echo ", " | sudo -S ls", " | gh auth login --with-token", " | docker login --password-stdin", "wget"],
  "config-secret": ["password", "secret", "token", "api_key", "access-key", "API key", "encryption_key", "ssh_pass", "$dbpass", "']", "**", "passphrase", "db_", " := ", "=>", "- ", ": ", ": ", " = ", "\n", "\n", "12→", "+", " # note"],
  "named-secret": ["- name: DB_PASSWORD", "<key>ApiKey</key>", "<string>", "</string>", "<password>a1B2c3D4e5F6g7H8</x>", "<string name=\"api_key\">a1B2c3D4e5F6g7H8</x>", "name: ", "key=\"", "name=\"", "<", ">", "</", "DB_", "password", "TOKEN", "api_key", "_PROD", "\n  ", "value: ", "value=\"", "${DB_PASSWORD:", "${api_key:-", "}", " translatable=\"false\">", "\"value\":", "13\u2192"],
  "connection-password": ["Server=db;", "; ", "Password=", "Pwd = ", "password=", "SharedAccessKey=", ";User Id=sa", ";Encrypt=True", "{x}"],
  "env-secret": ["setenv ", "%env ", "set -gx ", "ENV ", "export ", "API", "DB_", "KEY", "SECRET", "TOKEN", "PASSWORD", "PASSPHRASE", "_PWD", "_PASS", "_PROD", "_BASE64", "_2", "=", "="],
};

test("a gate never says no to a text its rule matches", () => {
  const gated = SECRET_RULES.filter((rule) => rule.gate);
  assert.deepEqual(gated.map((rule) => rule.id).sort(), Object.keys(PIECES).sort(), "add the pieces of a new gate's rule here");
  let seed = 1;
  const random = (n: number): number => {
    seed = (seed ^ (seed << 13)) >>> 0;
    seed = (seed ^ (seed >>> 17)) >>> 0;
    seed = (seed ^ (seed << 5)) >>> 0;
    return seed % n;
  };
  for (const { id, regex, gate } of gated) {
    const gates = [gate!].flat() as RegExp[];
    assert.ok(!gates.some((one) => one.global || one.sticky), `${id}: the gate must not keep a position`);
    const joined = JOINED_RULES.find(({ members }) => members.some((rule) => rule.id === id))?.any;
    const pieces = [...PIECES[id]!, ...VALUES, ...MARKS];
    let matches = 0;
    for (let i = 0; i < 200_000; i++) {
      let text = "";
      for (let k = 2 + random(9); k > 0; k--) text += pieces[random(pieces.length)];
      regex.lastIndex = 0;
      if (!regex.test(text)) continue;
      matches++;
      assert.ok(gates.some((one) => one.test(text)), `${id}: ${JSON.stringify(text)}`);
      if (joined) assert.ok(joined.test(text), `${id}, joined: ${JSON.stringify(text)}`);
    }
    regex.lastIndex = 0;
    assert.ok(matches > 10, `${id}: only ${matches} texts matched, the test proves nothing`);
  }
});

test("the joined search says yes to every text that one of its rules matches", () => {
  const ids = JOINED_RULES.flatMap(({ members }) => members.map((rule) => rule.id));
  assert.ok(ids.length > 30, `only ${ids.length} rules are joined`);
  for (const id of ["github-token", "openai-key", "jwt", "command-password", "bearer-token"]) assert.ok(ids.includes(id), id);
  // its gate has a part that does not start at the edge of a word
  assert.ok(!ids.includes("named-secret"));
  for (const { any, members } of JOINED_RULES) {
    assert.ok(!any.global && !any.sticky);
    for (const { id, regex } of members) {
      for (const sample of SAMPLES[id]!.match) {
        for (const text of [sample, `"${sample}"`, `x ${sample} y`, `x\n${sample}\ny`, `x${sample}`, `\\n${sample}`]) {
          regex.lastIndex = 0;
          if (regex.test(text)) assert.ok(any.test(text), id);
          regex.lastIndex = 0;
        }
      }
    }
  }
});
