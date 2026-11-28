/**
 * Eval flow for an inbound-auth A2A agent template.
 *
 * The server flow in index.ts assumes an MCP server: it starts dist/server.js,
 * probes POST /mcp, and signs a user in through a browser. An A2A agent serves
 * /.well-known/agent-card.json and /a2a/jsonrpc instead, needs AGENT_BASE_URL
 * before it will boot, and is called by other agents rather than by a browser
 * session. So this flow keeps the shape (zone, provision, build agent, start,
 * verify) and swaps the pieces:
 *
 * - Provisioning registers the agent itself as a resource, so a token can be
 *   minted for it, plus a second resource as the audience negative control.
 *   See provision-a2a.ts.
 * - Identity comes from impersonation, so the run is headless. See
 *   impersonate.ts.
 * - Verification is inbound: discovery documents and the JSON-RPC auth gate.
 *   See verify-a2a.ts.
 *
 * Built to be shared by the two-agent delegation template (ECO-102).
 */

import * as path from "node:path";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { getOrCreateEvalZone, deleteZone } from "./zone.js";
import { EvalProvisioning } from "./provision.js";
import { evalOrigin } from "./run-identity.js";
import {
  provisionA2AAgent,
  provisionA2ADelegation,
} from "./provision-a2a.js";
import { runBuildAgent } from "./agent.js";
import type { BuildAgentUsage } from "./build-agent-usage.js";
import { impersonateUser, resolveZoneUserIdentifier } from "./impersonate.js";
import { verifyA2AAgent, verifyA2ADelegation } from "./verify-a2a.js";
import { stopProcessGroup } from "./stop.js";

const execFileAsync = promisify(execFile);

const BUILD_NOTES = [
  "Provisioning is complete and .env is final: do not verify it against the zone",
  "and do not change it. AGENT_BASE_URL deliberately points at localhost and",
  "SNOWFLAKE_* are deliberately unset: the agent boots in degraded mode by design.",
  "SPEC.md describes Snowflake, Tailscale Funnel, Fly.io, a public-key credential,",
  "and keycard CLI provisioning: those belong to a production deployment, not to",
  "this run, and none of them is your job. Do not run keycard CLI commands, do",
  "not call the zone or any HTTP endpoint, and do not start the agent.",
  "Your entire job is two commands: npm install, then npm run build. Then print",
  "the marker.",
].join("\n");

const DELEGATION_BUILD_NOTES = [
  "Provisioning is complete and .env is final: do not verify it against the zone",
  "and do not change it. CALLER_BASE_URL and TARGET_BASE_URL deliberately point",
  "at localhost. SPEC.md describes keycard CLI provisioning of two applications",
  "and two resources: that is done, and none of it is your job. Do not run",
  "keycard CLI commands, do not call the zone or any HTTP endpoint, and do not",
  "start either agent. Your entire job is: uv sync, then",
  "uv run python -c \"import caller_agent, target_agent\" with the .env loaded.",
  "Then print the marker.",
].join("\n");

const JAVA_DELEGATION_BUILD_NOTES = [
  "Provisioning is complete and .env and keycard.toml are final. The harness passes the caller credentials directly to the caller at runtime. Do not look for them or add them.",
  "Do not run keycard CLI commands, call the zone or any HTTP endpoint, or start either agent.",
  "Your entire job is to build with ./gradlew installDist and then print the marker.",
  "The harness starts both roles from build/install/a2a-delegation-java/bin/a2a-delegation-java.",
].join("\n");

const TYPESCRIPT_DELEGATION_BUILD_NOTES = [
  "Provisioning is complete and .env and keycard.toml are final. The harness passes the caller credentials directly to the caller at runtime.",
  "Do not look for credentials, run keycard CLI commands, call the zone or any HTTP endpoint, or start either agent.",
  "Your entire job is to run npm ci and npm run build, then print the marker.",
].join("\n");

const RUBY_DELEGATION_BUILD_NOTES = [
  "Provisioning is complete and .env and keycard.toml are final. The harness passes the caller credentials directly to the caller at runtime.",
  "Do not look for credentials, run keycard CLI commands, call the zone or any HTTP endpoint, or start either agent.",
  "Your entire job is to run bundle install, verify target.ru loads without binding a port (set -a; . ./.env; set +a; bundle exec ruby -e 'require \"rack\"; Rack::Builder.parse_file(\"target.ru\")'), and syntax-check caller.ru (bundle exec ruby -c caller.ru), then print the marker.",
].join("\n");

function required(name: string): string {
  const val = process.env[name];
  if (!val) throw new Error(`Required env var ${name} is not set`);
  return val;
}

export async function runA2AEval(opts: {
  templateDir: string;
  templateName: string;
  runId: string;
  usage: BuildAgentUsage;
  language?: "python" | "typescript" | "java" | "ruby";
}): Promise<boolean> {
  if (opts.language === "python" || opts.language === "java" || opts.language === "ruby") {
    return runA2ADelegationEval({ ...opts, language: opts.language });
  }
  if (path.basename(opts.templateDir) === "a2a-delegation-typescript") {
    return runA2ADelegationEval({ ...opts, language: "typescript" });
  }
  const port = Number(process.env.EVAL_A2A_PORT ?? 9000);
  const agentUrl = `http://localhost:${port}`;
  const impersonatedUser = required("EVAL_TEST_USER_EMAIL");

  let zoneId: string | undefined;
  let ephemeral = false;
  let provisioning: EvalProvisioning | undefined;
  let agentProcess: ReturnType<typeof spawn> | undefined;

  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    await stopProcessGroup(agentProcess);
    if (zoneId && ephemeral) {
      console.log(`\nCleaning up zone ${zoneId}...`);
      await deleteZone(zoneId).catch((e) => console.error("Zone cleanup failed:", e));
    }
    // The agent generated a keypair into the working tree; the .env points at
    // the eval zone. Leave neither behind.
    await fs.rm(path.join(opts.templateDir, ".env"), { force: true }).catch(() => undefined);
    await fs.rm(path.join(opts.templateDir, "agent_keys"), { recursive: true, force: true }).catch(() => undefined);
    if (!ephemeral) await provisioning?.cleanup();
  };
  process.on("SIGINT", async () => {
    await cleanup().catch(console.error);
    process.exit(1);
  });

  let passed = false;
  try {
    console.log("1. Creating eval zone...");
    const evalZone = await getOrCreateEvalZone(opts.runId);
    const { token } = evalZone;
    ephemeral = evalZone.ephemeral;
    zoneId = evalZone.zone.id;
    console.log(`   Zone: ${evalZone.zone.id} (${evalZone.zone.issuerUrl})`);
    if (ephemeral) {
      throw new Error(
        "The A2A template needs the persistent eval zone: impersonation targets " +
          "EVAL_TEST_USER_EMAIL, which must already exist as a zone user, and a fresh " +
          "ephemeral zone has no users. Set EVAL_ZONE_ID and EVAL_ZONE_ISSUER_URL.",
      );
    }

    console.log("\n2. Provisioning resources...");
    await execFileAsync("bash", ["-c", `lsof -ti :${port} | xargs kill -9 2>/dev/null; true`]);
    provisioning = new EvalProvisioning(evalZone.zone.id, token);
    await provisioning.sweepStale();
    const provisioned = await provisionA2AAgent({
      zoneId: evalZone.zone.id,
      zoneIssuerUrl: evalZone.zone.issuerUrl,
      runId: opts.runId,
      token,
      provisioning,
      templateDir: opts.templateDir,
      agentBaseUrl: evalOrigin(opts.runId, port),
      port,
    });

    console.log("\n3. Running agent (verify config + build)...");
    const buildOptions = {
      templateDir: opts.templateDir,
      zoneIssuerUrl: evalZone.zone.issuerUrl,
      resourceIdentifier: provisioned.agentResourceIdentifier,
      usage: opts.usage,
      language: "typescript" as const,
      notes: BUILD_NOTES,
    };
    let build = await runBuildAgent(buildOptions);
    if (!build.success) {
      console.log("   First build attempt failed; retrying once...");
      build = await runBuildAgent(buildOptions);
    }
    console.log(build.output.split("\n").slice(-5).join("\n"));
    if (!build.success) {
      console.error("--- build agent output tail ---");
      console.error(build.output.split("\n").slice(-60).join("\n"));
      throw new Error("Build failed: the agent could not build the template");
    }
    console.log("   Build succeeded");

    console.log("\n4. Minting user tokens by impersonation (no browser)...");
    const userIdentifier = await resolveZoneUserIdentifier(evalZone.zone.id, impersonatedUser, token);
    const mint = (resource: string) => impersonateUser({
      zoneIssuerUrl: evalZone.zone.issuerUrl,
      clientId: provisioned!.applicationClientId,
      clientSecret: provisioned!.applicationClientSecret,
      userIdentifier,
      resource,
    });
    const identity = await mint(provisioned.agentResourceIdentifier);
    console.log(`   Agent token: sub ${String(identity.claims.sub)}, aud ${JSON.stringify(identity.claims.aud)}`);
    const foreign = await mint(provisioned.otherResourceIdentifier);
    console.log(`   Foreign token: aud ${JSON.stringify(foreign.claims.aud)}`);

    console.log("\n5. Starting the agent...");
    agentProcess = spawn("node", ["--env-file-if-exists=.env", "dist/index.js"], {
      cwd: opts.templateDir,
      env: { ...process.env, PORT: String(port) },
      detached: true,
    });
    agentProcess.stderr?.on("data", (d: Buffer) => process.stderr.write(`[agent] ${d}`));
    agentProcess.stdout?.on("data", (d: Buffer) => process.stdout.write(`[agent] ${d}`));
    agentProcess.unref();

    let ready = false;
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      try {
        if ((await fetch(`${agentUrl}/.well-known/jwks.json`)).ok) { ready = true; break; }
      } catch { /* not yet */ }
    }
    if (!ready) throw new Error("The agent did not serve /.well-known/jwks.json in time");
    console.log("   Agent ready");

    console.log("\n6. Verifying the agent...");
    const result = await verifyA2AAgent({
      agentUrl,
      accessToken: identity.accessToken,
      foreignAccessToken: foreign.accessToken,
    });

    console.log("\n=== Results ===");
    for (const c of result.checks) {
      console.log(`  ${c.passed ? "\u2713" : "\u2717"} ${c.name}${c.detail ? `: ${c.detail}` : ""}`);
    }
    passed = result.passed;
  } catch (err) {
    console.error("\nEval failed:", err instanceof Error ? (err.stack ?? err.message) : String(err));
  } finally {
    await cleanup();
  }
  return passed;
}

async function waitForHealthz(url: string, label: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      if ((await fetch(`${url}/healthz`)).ok) return;
    } catch { /* not yet */ }
  }
  throw new Error(`The ${label} did not serve /healthz in time`);
}

/**
 * The two-agent delegation flow runs the caller on EVAL_A2A_PORT and the
 * target on the next port. The user's token is minted for the caller by
 * impersonation, and the caller exchanges it for the target.
 */
async function runA2ADelegationEval(opts: {
  templateDir: string;
  templateName: string;
  runId: string;
  usage: BuildAgentUsage;
  language: "python" | "java" | "typescript" | "ruby";
}): Promise<boolean> {
  const callerPort = Number(process.env.EVAL_A2A_PORT ?? 9000);
  const targetPort = callerPort + 1;
  const callerUrl = `http://localhost:${callerPort}`;
  const targetUrl = `http://localhost:${targetPort}`;
  const targetResourceIdentifier = evalOrigin(opts.runId, targetPort);
  const impersonatedUser = required("EVAL_TEST_USER_EMAIL");
  const java = opts.language === "java";
  const typescript = opts.language === "typescript";
  const ruby = opts.language === "ruby";

  let templateDir = opts.templateDir;
  let javaWorkspace: string | undefined;
  let zoneId: string | undefined;
  let ephemeral = false;
  let provisioning: EvalProvisioning | undefined;
  const agents: Array<ReturnType<typeof spawn>> = [];
  let cleanedUp = false;

  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    for (const agent of agents) {
      await stopProcessGroup(agent);
    }
    if (zoneId && ephemeral) {
      console.log(`\nCleaning up zone ${zoneId}...`);
      await deleteZone(zoneId).catch((e) => console.error("Zone cleanup failed:", e));
    }
    try {
      if (javaWorkspace) {
        await fs.rm(javaWorkspace, { recursive: true, force: true });
      } else if (!java) {
        await fs.rm(path.join(templateDir, ".env"), { force: true }).catch(() => undefined);
        if (ruby) {
          await fs.rm(path.join(templateDir, "Gemfile.lock"), { force: true }).catch(() => undefined);
        }
      }
    } finally {
      if (!ephemeral) await provisioning?.cleanup();
    }
  };
  process.on("SIGINT", async () => {
    await cleanup().catch(console.error);
    process.exit(1);
  });

  const start = async (label: string, command: string, args: string[], env: NodeJS.ProcessEnv) => {
    const agent = spawn(command, args, {
      cwd: templateDir,
      env,
      detached: true,
    });
    agent.stderr?.on("data", (d: Buffer) => process.stderr.write(`[${label}] ${d}`));
    agent.stdout?.on("data", (d: Buffer) => process.stdout.write(`[${label}] ${d}`));
    agents.push(agent);
    await once(agent, "spawn");
    agent.unref();
  };

  let passed = false;
  try {
    if (java) {
      javaWorkspace = await fs.mkdtemp(path.join(tmpdir(), "template-eval-java-"));
      templateDir = path.join(javaWorkspace, opts.templateName);
      const excluded = new Set([".gradle", "build", "keycard.toml"]);
      await fs.cp(opts.templateDir, templateDir, {
        recursive: true,
        filter: (source) => {
          const name = path.basename(source);
          return !excluded.has(name) && !/^\.env(?:\.|$)/.test(name);
        },
      });
    }

    console.log("1. Creating eval zone...");
    const evalZone = await getOrCreateEvalZone(opts.runId);
    const { token } = evalZone;
    ephemeral = evalZone.ephemeral;
    zoneId = evalZone.zone.id;
    console.log(`   Zone: ${evalZone.zone.id} (${evalZone.zone.issuerUrl})`);
    if (ephemeral) {
      throw new Error(
        "The delegation template needs the persistent eval zone: impersonation targets " +
          "EVAL_TEST_USER_EMAIL, which must already exist as a zone user. " +
          "Set EVAL_ZONE_ID and EVAL_ZONE_ISSUER_URL.",
      );
    }

    console.log("\n2. Provisioning two applications and two resources...");
    await execFileAsync("bash", ["-c", `lsof -ti :${callerPort},:${targetPort} | xargs kill -9 2>/dev/null; true`]);
    provisioning = new EvalProvisioning(evalZone.zone.id, token);
    await provisioning.sweepStale();
    const provisioned = await provisionA2ADelegation({
      zoneId: evalZone.zone.id,
      zoneIssuerUrl: evalZone.zone.issuerUrl,
      runId: opts.runId,
      token,
      provisioning,
      templateDir,
      callerBaseUrl: evalOrigin(opts.runId, callerPort),
      targetBaseUrl: targetResourceIdentifier,
      writeCallerCredentials: !java && !typescript && !ruby,
    });

    if (!typescript && !ruby) {
      const [command, args] = java ? ["./gradlew", ["installDist"]] : ["uv", ["sync"]];
      const install = [command, ...args].join(" ");
      console.log(`\n3. Pre-warming the template with ${install}...`);
      await execFileAsync(command, args, { cwd: templateDir, timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
      console.log(`   ${install} complete`);
    } else {
      console.log(`\n3. No pre-warm needed for ${ruby ? "bundler" : "npm"}...`);
    }

    console.log("\n4. Running agent (verify config + build)...");
    const buildOptions = {
      templateDir,
      zoneIssuerUrl: evalZone.zone.issuerUrl,
      resourceIdentifier: provisioned.callerResourceIdentifier,
      usage: opts.usage,
      language: opts.language,
      notes: java
        ? JAVA_DELEGATION_BUILD_NOTES
        : typescript
          ? TYPESCRIPT_DELEGATION_BUILD_NOTES
          : ruby
            ? RUBY_DELEGATION_BUILD_NOTES
            : DELEGATION_BUILD_NOTES,
    };
    let build = await runBuildAgent(buildOptions);
    if (!build.success) {
      console.log("   First build attempt failed; retrying once...");
      build = await runBuildAgent(buildOptions);
    }
    console.log(build.output.split("\n").slice(-5).join("\n"));
    if (!build.success) {
      console.error("--- build agent output tail ---");
      console.error(build.output.split("\n").slice(-60).join("\n"));
      throw new Error("Build failed: the agent could not build the template");
    }
    console.log("   Build succeeded");

    console.log("\n5. Minting the user's token for the caller by impersonation (no browser)...");
    const userIdentifier = await resolveZoneUserIdentifier(evalZone.zone.id, impersonatedUser, token);
    const identity = await impersonateUser({
      zoneIssuerUrl: evalZone.zone.issuerUrl,
      clientId: provisioned.callerClientId,
      clientSecret: provisioned.callerClientSecret,
      userIdentifier,
      resource: provisioned.callerResourceIdentifier,
    });
    console.log(`   User token: sub ${String(identity.claims.sub)}, aud ${JSON.stringify(identity.claims.aud)}`);

    console.log("\n6. Starting the target and the caller...");
    if (java) {
      const script = `./build/install/${opts.templateName}/bin/${opts.templateName}`;
      // Java uses the process environment, including the credentials omitted from .env.
      const agentEnv = {
        ...process.env,
        KEYCARD_URL: evalZone.zone.issuerUrl,
        CALLER_BASE_URL: provisioned.callerResourceIdentifier,
        TARGET_BASE_URL: targetResourceIdentifier,
      };
      await start("target", script, ["target"], { ...agentEnv, PORT: String(targetPort) });
      await start("caller", script, ["caller"], {
        ...agentEnv,
        PORT: String(callerPort),
        KEYCARD_CLIENT_ID: provisioned.callerClientId,
        KEYCARD_CLIENT_SECRET: provisioned.callerClientSecret,
      });
    } else if (typescript) {
      const agentEnv = {
        ...process.env,
        KEYCARD_URL: evalZone.zone.issuerUrl,
        CALLER_BASE_URL: provisioned.callerResourceIdentifier,
        TARGET_BASE_URL: targetResourceIdentifier,
        CALLER_PORT: String(callerPort),
        TARGET_PORT: String(targetPort),
      };
      const startTypeScript = (role: "caller" | "target", env: NodeJS.ProcessEnv) =>
        start(role, "node", ["dist/index.js", role], env);
      await startTypeScript("target", agentEnv);
      await startTypeScript("caller", {
        ...agentEnv,
        KEYCARD_CLIENT_ID: provisioned.callerClientId,
        KEYCARD_CLIENT_SECRET: provisioned.callerClientSecret,
      });
    } else if (ruby) {
      const agentEnv = {
        ...process.env,
        KEYCARD_URL: evalZone.zone.issuerUrl,
        CALLER_BASE_URL: provisioned.callerResourceIdentifier,
        TARGET_BASE_URL: targetResourceIdentifier,
        CALLER_PORT: String(callerPort),
        TARGET_PORT: String(targetPort),
      };
      await start("target", "bundle", ["exec", "rackup", "--host", "0.0.0.0", "--port", String(targetPort), "target.ru"], agentEnv);
      await start("caller", "bundle", ["exec", "rackup", "--host", "0.0.0.0", "--port", String(callerPort), "caller.ru"], {
        ...agentEnv,
        KEYCARD_CLIENT_ID: provisioned.callerClientId,
        KEYCARD_CLIENT_SECRET: provisioned.callerClientSecret,
      });
    } else {
      const startPython = (role: "caller" | "target", port: number) =>
        start(role, "uv", ["run", "uvicorn", `${role}_agent:app`, "--host", "0.0.0.0", "--port", String(port)], { ...process.env });
      await startPython("target", targetPort);
      await startPython("caller", callerPort);
    }
    await waitForHealthz(targetUrl, "target");
    await waitForHealthz(callerUrl, "caller");
    console.log("   Both agents ready");

    console.log("\n7. Verifying delegation...");
    const result = await verifyA2ADelegation({
      callerUrl,
      targetUrl,
      targetResourceIdentifier,
      userAccessToken: identity.accessToken,
      userIdentifier,
      callerApplicationIdentifier: provisioned.callerApplicationIdentifier,
    });
    console.log("\n=== Results ===");
    for (const c of result.checks) {
      console.log(`  ${c.passed ? "\u2713" : "\u2717"} ${c.name}${c.detail ? `: ${c.detail}` : ""}`);
    }
    passed = result.passed;
  } catch (err) {
    console.error("\nEval failed:", err instanceof Error ? (err.stack ?? err.message) : String(err));
  } finally {
    await cleanup();
  }
  return passed;
}
