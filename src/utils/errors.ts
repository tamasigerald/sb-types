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

/** Environment values shorter than this are not treated as secrets. */
const MIN_ENV_SECRET_LENGTH = 8;

const SECRET_NAME = /token|secret|password|api_?key/i;

/** Registers the values of token-like environment variables, so config errors never show them. */
export const registerEnvSecrets = (env: NodeJS.ProcessEnv = process.env) => {
  for (const [name, value] of Object.entries(env)) {
    // A short value (`MAX_TOKENS=4`) is no secret, and hiding it would garble messages.
    if (SECRET_NAME.test(name) && value && value.length >= MIN_ENV_SECRET_LENGTH) registerSecret(value);
  }
};

/** The message of any thrown value, including ones that are not errors, such as `null`. */
export const errorMessage = (error: unknown) => {
  try {
    const message = (error as { message?: unknown } | null | undefined)?.message;
    if (typeof message === "string" && message) return message;
    return String(error);
  } catch {
    return "a value that cannot be read was thrown";
  }
};

/** Replaces every registered secret, raw or URL-encoded in either style, with `***`. The longest go first, so one secret never leaves part of another visible. */
export const redact = (message: string) => {
  const variants = new Set<string>();
  for (const secret of secrets) {
    variants.add(secret);
    variants.add(encodeURIComponent(secret));
    variants.add(new URLSearchParams({ t: secret }).toString().slice(2));
  }

  let result = message;
  for (const variant of [...variants].sort((a, b) => b.length - a.length)) {
    result = result.split(variant).join("***");
  }
  return result;
};

/** Turns any thrown value into a readable, token-free message. */
export const formatError = (error: unknown) => {
  if (error instanceof CliError) return redact(error.message);
  return redact(`Unexpected error: ${errorMessage(error)}`);
};
