/** An error whose message is meant to be shown to the user as is. */
export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliError";
  }
}

const secrets = new Set<string>();

/** Registers a value (such as the API token) that must never appear in a message. */
export const registerSecret = (secret: unknown) => {
  if (typeof secret === "string" && secret) secrets.add(secret);
};

const SECRET_NAME = /token|secret|password|api_?key/i;

/** Registers the values of token-like environment variables, so config errors never show them. */
export const registerEnvSecrets = (env: NodeJS.ProcessEnv = process.env) => {
  for (const [name, value] of Object.entries(env)) {
    if (SECRET_NAME.test(name)) registerSecret(value);
  }
};

/** The message of any thrown value, including ones that are not errors, such as `null`. */
export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Replaces every registered secret, raw or URL-encoded in either style, with `***`. */
export const redact = (message: string) => {
  let result = message;
  for (const secret of secrets) {
    const queryEncoded = new URLSearchParams({ t: secret }).toString().slice(2);
    for (const variant of new Set([secret, encodeURIComponent(secret), queryEncoded])) {
      result = result.split(variant).join("***");
    }
  }
  return result;
};

/** Turns any thrown value into a readable, token-free message. */
export const formatError = (error: unknown) => {
  if (error instanceof CliError) return redact(error.message);
  return redact(`Unexpected error: ${errorMessage(error)}`);
};
