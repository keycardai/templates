import { z } from "zod";

const Env = z.object({
  AGENT_BASE_URL: z.string().url(),
  KEYCARD_URL: z.string().url(),
  KEYCARD_RESOURCE_ID: z.string().optional(),

  AGENT_PROVIDER: z.string().default("anthropic"),
  AGENT_MODEL: z.string().default("claude-sonnet-4-6"),
  PORT: z.coerce.number().int().positive().default(9000),
  AGENT_KEYS_DIR: z.string().default("./agent_keys"),
  AGENT_NAME: z.string().default("autonomous-agent-snowflake-wif"),

  SNOWFLAKE_ACCOUNT: z.string().optional(),
  SNOWFLAKE_USER: z.string().optional(),
  SNOWFLAKE_DATABASE: z.string().optional(),
  SNOWFLAKE_WAREHOUSE: z.string().optional(),
  SNOWFLAKE_ROLE: z.string().optional(),
});

export type Env = z.infer<typeof Env>;

// Read only the variables this agent uses, by name, instead of handing the
// whole environment to the parser. The list shows at a glance what the agent
// reads, and static analysis can tell that logging a field such as
// AGENT_BASE_URL does not log secrets such as provider API keys.
export function loadEnv(): Env {
  return Env.parse({
    AGENT_BASE_URL: process.env.AGENT_BASE_URL,
    KEYCARD_URL: process.env.KEYCARD_URL,
    KEYCARD_RESOURCE_ID: process.env.KEYCARD_RESOURCE_ID,

    AGENT_PROVIDER: process.env.AGENT_PROVIDER,
    AGENT_MODEL: process.env.AGENT_MODEL,
    PORT: process.env.PORT,
    AGENT_KEYS_DIR: process.env.AGENT_KEYS_DIR,
    AGENT_NAME: process.env.AGENT_NAME,

    SNOWFLAKE_ACCOUNT: process.env.SNOWFLAKE_ACCOUNT,
    SNOWFLAKE_USER: process.env.SNOWFLAKE_USER,
    SNOWFLAKE_DATABASE: process.env.SNOWFLAKE_DATABASE,
    SNOWFLAKE_WAREHOUSE: process.env.SNOWFLAKE_WAREHOUSE,
    SNOWFLAKE_ROLE: process.env.SNOWFLAKE_ROLE,
  } satisfies Record<keyof Env, string | undefined>);
}
