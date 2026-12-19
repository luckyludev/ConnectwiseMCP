import { spawnSync } from "node:child_process";
import {
  chmod,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { parse as parseJsonc } from "jsonc-parser";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

async function readJson(relativePath) {
  const path = new URL(relativePath, import.meta.url);
  return JSON.parse(await readFile(path, "utf8"));
}

async function readWranglerConfig() {
  const path = new URL("../wrangler.jsonc", import.meta.url);
  const source = await readFile(path, "utf8");
  const errors = [];
  const config = parseJsonc(source, errors, { allowTrailingComma: true });

  expect(errors).toEqual([]);
  return config;
}

function workflowUses(source) {
  const workflow = parseYaml(source);
  const jobs = workflow?.jobs;
  if (!jobs || typeof jobs !== "object" || Array.isArray(jobs)) {
    throw new TypeError("workflow must define a jobs mapping");
  }

  const references = [];
  for (const job of Object.values(jobs)) {
    if (!job || typeof job !== "object" || Array.isArray(job)) continue;
    if (Object.hasOwn(job, "uses")) references.push(job.uses);
    if (!Array.isArray(job.steps)) continue;
    for (const step of job.steps) {
      if (
        step &&
        typeof step === "object" &&
        !Array.isArray(step) &&
        Object.hasOwn(step, "uses")
      ) {
        references.push(step.uses);
      }
    }
  }
  return references;
}

function mutableWorkflowUses(source) {
  return workflowUses(source).filter(
    (reference) =>
      typeof reference !== "string" ||
      (!reference.startsWith("./") &&
        !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[^\s@]+)*@[0-9a-f]{40}$/u.test(
          reference,
        )),
  );
}

describe("dependency maintenance configuration", () => {
  it("pins every external GitHub Action to an immutable commit SHA", async () => {
    const workflowsDirectory = new URL(
      "../.github/workflows/",
      import.meta.url,
    );
    const workflowNames = (await readdir(workflowsDirectory))
      .filter((name) => /\.ya?ml$/u.test(name))
      .sort();

    expect(workflowNames.length).toBeGreaterThan(0);
    for (const name of workflowNames) {
      const workflow = await readFile(
        new URL(name, workflowsDirectory),
        "utf8",
      );
      expect(mutableWorkflowUses(workflow), name).toEqual([]);
    }
  });

  it("detects mutable action references without rejecting local actions", () => {
    const pinned = "a".repeat(40);
    const source = `
      jobs:
        inline:
          steps: [{ "uses": "actions/checkout@main" }]
        local:
          steps:
            - uses: ./actions/build
            - uses: owner/action/subpath@${pinned}
        reusable:
          uses: owner/workflows/.github/workflows/build.yml@feature
        run-only:
          steps:
            - run: npm test
    `;

    expect(mutableWorkflowUses(source)).toEqual([
      "actions/checkout@main",
      "owner/workflows/.github/workflows/build.yml@feature",
    ]);
  });

  it("covers maintained dependency surfaces without unsafe Python lock updates", async () => {
    const [source, v2Workflow, legacyWorkflow, npmConfig, v2Package] =
      await Promise.all([
        readFile(new URL("../.github/dependabot.yml", import.meta.url), "utf8"),
        readFile(
          new URL("../.github/workflows/v2-ci.yml", import.meta.url),
          "utf8",
        ),
        readFile(
          new URL("../.github/workflows/legacy-oauth-ci.yml", import.meta.url),
          "utf8",
        ),
        readFile(new URL("../.npmrc", import.meta.url), "utf8"),
        readJson("../package.json"),
      ]);
    const entries = [
      ...source.matchAll(
        /  - package-ecosystem: "([^"]+)"\n    directory: "([^"]+)"/gu,
      ),
    ].map((match) => ({ ecosystem: match[1], directory: match[2] }));

    expect(source).toMatch(/^version: 2$/mu);
    expect(entries).toEqual([
      { ecosystem: "npm", directory: "/" },
      { ecosystem: "npm", directory: "/deploy/cwm-mcp" },
      { ecosystem: "github-actions", directory: "/" },
      { ecosystem: "docker", directory: "/deploy/http-gateway" },
      { ecosystem: "docker-compose", directory: "/deploy/http-gateway" },
    ]);
    expect(source.match(/interval: "weekly"/gu)).toHaveLength(5);
    expect(source.match(/timezone: "America\/New_York"/gu)).toHaveLength(5);
    expect(source).not.toContain('package-ecosystem: "pip"');
    expect(v2Workflow.match(/- "config\/\*\*"/gu)).toHaveLength(1);
    expect(v2Workflow.match(/- "\.github\/dependabot\.yml"/gu)).toHaveLength(1);
    expect(v2Workflow.match(/- "\.github\/workflows\/\*\*"/gu)).toHaveLength(1);
    expect(
      legacyWorkflow.match(/- "\.github\/dependabot\.yml"/gu),
    ).toHaveLength(1);
    expect(legacyWorkflow).toContain("node-version: 24.11.0");
    expect(npmConfig).toBe("engine-strict=true\n");
    expect(v2Package.engines).toEqual({ node: "^24.11.0" });
    expect(v2Workflow.match(/- "\.npmrc"/gu)).toHaveLength(1);
  });

  it("pins patched transitive dependencies surfaced by the audit gate", async () => {
    const [rootPackage, lock] = await Promise.all([
      readJson("../package.json"),
      readJson("../package-lock.json"),
    ]);
    const patched = {
      "body-parser": "2.4.0",
      "fast-uri": "3.1.9",
      undici: "7.30.1",
    };

    for (const [name, version] of Object.entries(patched)) {
      expect(rootPackage.overrides?.[name]).toBe(version);
      expect(lock.packages?.[`node_modules/${name}`]?.version).toBe(version);
    }
  });

  it("pins and verifies the npm CLI before dependency operations", async () => {
    const expectedVersion = "11.6.1";
    const expectedPolicy = {
      name: "npm",
      version: expectedVersion,
      onFail: "error",
    };
    const [rootPackage, v2Workflow, legacyWorkflow] = await Promise.all([
      readJson("../package.json"),
      readFile(
        new URL("../.github/workflows/v2-ci.yml", import.meta.url),
        "utf8",
      ),
      readFile(
        new URL("../.github/workflows/legacy-oauth-ci.yml", import.meta.url),
        "utf8",
      ),
    ]);

    expect(rootPackage.packageManager).toBe(`npm@${expectedVersion}`);
    expect(rootPackage.devEngines?.packageManager).toEqual(expectedPolicy);
    expect(rootPackage.scripts?.["verify:npm"]).toBe(
      "node scripts/verify-npm-version.mjs",
    );
    expect(rootPackage.scripts?.check).toMatch(/^npm run verify:npm &&/u);
    expect(rootPackage.scripts?.["prepare:staging"]).toMatch(
      /verify-staging-release\.mjs && node scripts\/verify-npm-version\.mjs && npm ci/u,
    );

    for (const workflow of [v2Workflow, legacyWorkflow]) {
      const verificationOffset = workflow.indexOf(
        "run: node scripts/verify-npm-version.mjs",
      );
      const installOffset = workflow.indexOf("npm ci");
      expect(verificationOffset).toBeGreaterThan(-1);
      expect(installOffset).toBeGreaterThan(verificationOffset);
      expect(
        workflow.match(/run: node scripts\/verify-npm-version\.mjs/gu),
      ).toHaveLength(1);
    }

    const verifier = fileURLToPath(
      new URL("../scripts/verify-npm-version.mjs", import.meta.url),
    );
    const verified = spawnSync(process.execPath, [verifier], {
      cwd: new URL("../", import.meta.url),
      encoding: "utf8",
    });
    expect(verified.status, verified.stderr).toBe(0);
    expect(verified.stdout).toBe(`Verified npm ${expectedVersion}.\n`);

    const fakeBin = await mkdtemp(join(tmpdir(), "connectwise-fake-npm-"));
    try {
      const fakeNpm = join(fakeBin, "npm");
      await writeFile(fakeNpm, "#!/bin/sh\nprintf '11.6.2\\n'\n");
      await chmod(fakeNpm, 0o700);
      const rejected = spawnSync(process.execPath, [verifier], {
        cwd: new URL("../", import.meta.url),
        encoding: "utf8",
        env: { ...process.env, PATH: fakeBin },
      });
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toBe(
        `npm ${expectedVersion} is required before dependency operations.\n`,
      );
    } finally {
      await rm(fakeBin, { recursive: true, force: true });
    }
  });

  it("verifies registry signatures after installing and auditing both Node dependency trees", async () => {
    const [rootPackage, legacyWorkflow] = await Promise.all([
      readJson("../package.json"),
      readFile(
        new URL("../.github/workflows/legacy-oauth-ci.yml", import.meta.url),
        "utf8",
      ),
    ]);

    expect(rootPackage.scripts?.check).toMatch(
      /^npm run verify:npm && npm audit signatures && npm run scripts:check/u,
    );

    const installOffset = legacyWorkflow.indexOf(
      "npm ci --prefix deploy/cwm-mcp --ignore-scripts",
    );
    const signatureAuditOffset = legacyWorkflow.indexOf(
      "npm audit signatures --prefix deploy/cwm-mcp",
    );
    const vulnerabilityAuditOffset = legacyWorkflow.indexOf(
      "npm audit --prefix deploy/cwm-mcp --audit-level=moderate",
    );
    const nextStepOffset = legacyWorkflow.indexOf(
      "      - name: Seed ignored build-context canaries",
    );
    expect(installOffset).toBeGreaterThan(-1);
    expect(signatureAuditOffset).toBeGreaterThan(installOffset);
    expect(vulnerabilityAuditOffset).toBeGreaterThan(signatureAuditOffset);
    expect(nextStepOffset).toBeGreaterThan(vulnerabilityAuditOffset);
    expect(
      legacyWorkflow.match(/npm audit signatures --prefix deploy\/cwm-mcp/gu),
    ).toHaveLength(1);
  });

  it("pins every CI job to the reviewed Ubuntu runner image", async () => {
    const workflows = await Promise.all(
      ["v2-ci.yml", "legacy-oauth-ci.yml"].map((file) =>
        readFile(
          new URL(`../.github/workflows/${file}`, import.meta.url),
          "utf8",
        ),
      ),
    );

    for (const workflow of workflows) {
      expect(workflow).not.toContain("ubuntu-latest");
      const jobsSource = workflow.slice(workflow.indexOf("\njobs:\n") + 7);
      const jobs = [...jobsSource.matchAll(/^  ([A-Za-z0-9_-]+):\n/gmu)];
      expect(jobs.length).toBeGreaterThan(0);
      for (const [index, job] of jobs.entries()) {
        const nextOffset = jobs[index + 1]?.index;
        const jobSource = jobsSource.slice(
          job.index,
          nextOffset === undefined ? undefined : nextOffset,
        );
        expect(jobSource.match(/^    runs-on: .+$/gmu)).toEqual([
          "    runs-on: ubuntu-24.04",
        ]);
      }
    }
  });

  it("keeps the legacy rollback lock above the aiohttp security floor", async () => {
    const [input, setup, generatedRequirements, packageInfo, lock] =
      await Promise.all([
        readFile(
          new URL("../deploy/cwm-mcp/requirements.txt", import.meta.url),
          "utf8",
        ),
        readFile(
          new URL("../deploy/cwm-mcp/setup.py", import.meta.url),
          "utf8",
        ),
        readFile(
          new URL(
            "../deploy/cwm-mcp/cwm_api_gateway_mcp.egg-info/requires.txt",
            import.meta.url,
          ),
          "utf8",
        ),
        readFile(
          new URL(
            "../deploy/cwm-mcp/cwm_api_gateway_mcp.egg-info/PKG-INFO",
            import.meta.url,
          ),
          "utf8",
        ),
        readFile(
          new URL("../deploy/http-gateway/requirements.lock", import.meta.url),
          "utf8",
        ),
      ]);
    const lockedVersion = lock.match(/^aiohttp==(\d+)\.(\d+)\.(\d+)/mu);

    expect(input).toMatch(/^aiohttp>=3\.14\.4$/mu);
    expect(setup).toContain('"aiohttp>=3.14.4"');
    expect(generatedRequirements).toMatch(/^aiohttp>=3\.14\.4$/mu);
    expect(packageInfo).toMatch(/^Requires-Dist: aiohttp>=3\.14\.4$/mu);
    expect(lockedVersion).not.toBeNull();
    expect(
      lockedVersion
        .slice(1)
        .map(Number)
        .reduce((result, part, index) => result || part - [3, 14, 4][index], 0),
    ).toBeGreaterThanOrEqual(0);
  });

  it("keeps the legacy rollback lock above the multidict security floor", async () => {
    const [input, lock] = await Promise.all([
      readFile(
        new URL("../deploy/http-gateway/requirements.txt", import.meta.url),
        "utf8",
      ),
      readFile(
        new URL("../deploy/http-gateway/requirements.lock", import.meta.url),
        "utf8",
      ),
    ]);
    const lockedVersion = lock.match(/^multidict==(\d+)\.(\d+)\.(\d+)/mu);

    expect(input).toMatch(/^multidict>=6\.9\.1$/mu);
    expect(lockedVersion).not.toBeNull();
    expect(lockedVersion.slice(1).map(Number)).toEqual(
      expect.arrayContaining([expect.any(Number)]),
    );
    expect(
      lockedVersion
        .slice(1)
        .map(Number)
        .reduce((result, part, index) => result || part - [6, 9, 1][index], 0),
    ).toBeGreaterThanOrEqual(0);
  });

  it("installs legacy CI tooling only from a reproducible hash lock", async () => {
    const [workflow, input, lock] = await Promise.all([
      readFile(
        new URL("../.github/workflows/legacy-oauth-ci.yml", import.meta.url),
        "utf8",
      ),
      readFile(
        new URL("../deploy/http-gateway/requirements-ci.in", import.meta.url),
        "utf8",
      ),
      readFile(
        new URL("../deploy/http-gateway/requirements-ci.lock", import.meta.url),
        "utf8",
      ),
    ]);

    expect(input.trim().split("\n")).toEqual([
      "uv==0.14.0",
      "pytest==9.1.1",
      "ruff==0.16.1",
      "pip-audit==2.10.1",
      "certifi==2026.10.19",
      "filelock==4.3.0",
      "msgpack==1.2.3",
    ]);
    for (const dependency of input.trim().split("\n")) {
      expect(lock).toContain(`${dependency} \\`);
    }
    expect(lock).toContain("--hash=sha256:");
    expect(workflow).toContain("deploy/http-gateway/requirements-ci.lock");
    expect(workflow).toContain(
      "uv pip compile deploy/http-gateway/requirements-ci.in --python-version 3.12 --generate-hashes --no-emit-index-url --output-file deploy/http-gateway/requirements-ci.lock",
    );
    expect(workflow).toContain(
      "git diff --exit-code -- deploy/http-gateway/requirements-ci.lock deploy/http-gateway/requirements.lock",
    );
    expect(workflow).toContain(
      "pip-audit -r deploy/http-gateway/requirements-ci.lock",
    );
    const pipInstalls = workflow.match(/^\s*python -m pip install.*$/gmu) ?? [];
    expect(pipInstalls).toHaveLength(2);
    for (const command of pipInstalls) {
      expect(command).toContain("--require-hashes");
      expect(command).toContain("--only-binary=:all:");
    }
  });
});

describe("legacy rollback deployment surface", () => {
  it("quarantines the broad legacy MCP core behind the reviewed rollback image", async () => {
    const [readme, requirements, setup, generatedRequirements, packageInfo] =
      await Promise.all([
        readFile(
          new URL("../deploy/cwm-mcp/README.md", import.meta.url),
          "utf8",
        ),
        readFile(
          new URL("../deploy/cwm-mcp/requirements.txt", import.meta.url),
          "utf8",
        ),
        readFile(
          new URL("../deploy/cwm-mcp/setup.py", import.meta.url),
          "utf8",
        ),
        readFile(
          new URL(
            "../deploy/cwm-mcp/cwm_api_gateway_mcp.egg-info/requires.txt",
            import.meta.url,
          ),
          "utf8",
        ),
        readFile(
          new URL(
            "../deploy/cwm-mcp/cwm_api_gateway_mcp.egg-info/PKG-INFO",
            import.meta.url,
          ),
          "utf8",
        ),
      ]);

    expect(readme).toContain("**Rollback-only component:**");
    expect(readme).toContain(
      "must not be installed or exposed as a standalone MCP server",
    );
    expect(readme).toContain("docs/cutover-rollback-runbook.md");
    expect(readme).toContain(
      "successful canonical `main` `legacy-oauth-ci` run",
    );
    expect(readme).not.toMatch(/npm install|-g jasondsmith72|pip install -e/iu);
    expect(readme).not.toMatch(
      /CONNECTWISE_(?:PRIVATE_KEY|PUBLIC_KEY|API_URL)/u,
    );
    expect(readme).not.toContain("0.0.0.0");

    expect(requirements).toMatch(/^mcp>=1\.3\.0,<2$/mu);
    expect(setup).toContain('"mcp>=1.3.0,<2"');
    expect(generatedRequirements).toMatch(/^mcp<2,>=1\.3\.0$/mu);
    expect(packageInfo).toMatch(/^Requires-Dist: mcp<2,>=1\.3\.0$/mu);
  });

  it("allows only the CI-verified Docker/FastAPI rollback descriptors", async () => {
    const [deploymentFiles, legacyWorkflow, v2Workflow] = await Promise.all([
      readdir(new URL("../deploy/", import.meta.url), { recursive: true }),
      readFile(
        new URL("../.github/workflows/legacy-oauth-ci.yml", import.meta.url),
        "utf8",
      ),
      readFile(
        new URL("../.github/workflows/v2-ci.yml", import.meta.url),
        "utf8",
      ),
    ]);
    const descriptors = deploymentFiles
      .filter((path) =>
        /(?:^|\/)(?:Dockerfile(?:\..+)?|Containerfile(?:\..+)?|(?:docker-)?compose(?:\..+)?\.ya?ml)$/u.test(
          path,
        ),
      )
      .sort();

    expect(descriptors).toEqual([
      "http-gateway/Dockerfile",
      "http-gateway/docker-compose.yml",
    ]);
    expect(legacyWorkflow.match(/- "deploy\/\*\*"/gu)).toHaveLength(1);
    expect(v2Workflow.match(/- "deploy\/\*\*"/gu)).toHaveLength(1);
    expect(v2Workflow.match(/- "README\.md"/gu)).toHaveLength(1);
    expect(v2Workflow.match(/- "\.github\/workflows\/\*\*"/gu)).toHaveLength(1);

    const legacyPushTrigger = legacyWorkflow.match(
      /^  push:\n(?<body>(?:    [^\n]*\n)*)/mu,
    );
    expect(legacyPushTrigger?.groups?.body).toBe("    branches: [main]\n");
    expect(legacyWorkflow).toContain(
      "group: legacy-oauth-ci-${{ github.event_name }}-${{ github.event_name == 'push' && github.sha || github.ref }}",
    );

    const v2PushTrigger = v2Workflow.match(
      /^  push:\n(?<body>(?:    [^\n]*\n)*)/mu,
    );
    expect(v2PushTrigger?.groups?.body).toBe("    branches: [main]\n");
    expect(v2Workflow).toContain(
      "group: v2-ci-${{ github.event_name }}-${{ github.event_name == 'push' && github.sha || github.ref }}",
    );
  });

  it("labels local legacy builds as development-only rollback exclusions", async () => {
    const [readme, exampleEnvironment] = await Promise.all([
      readFile(new URL("../README.md", import.meta.url), "utf8"),
      readFile(
        new URL("../deploy/http-gateway/.env.example", import.meta.url),
        "utf8",
      ),
    ]);
    const localSetupOffset = readme.indexOf(
      "## Local development Docker setup (gateway only)",
    );
    const nextSectionOffset = readme.indexOf("\n## ", localSetupOffset + 1);
    const localSetup = readme.slice(localSetupOffset, nextSectionOffset);

    expect(localSetupOffset).toBeGreaterThan(-1);
    expect(localSetup).toContain("**Development only:**");
    expect(localSetup).toContain("--no-build --pull never");
    expect(localSetup).toContain("docker compose up -d --build mcp-gateway");
    expect(localSetup).toContain(
      "not the supported emergency rollback procedure",
    );
    expect(localSetup).toContain("do not attach a tunnel or public route");
    expect(localSetup).not.toContain("connectwisemcp.funcshun.com");
    expect(localSetup).not.toContain("CLOUDFLARE_TUNNEL_TOKEN");
    expect(readme).not.toContain("Test via Cloudflare");
    expect(readme).not.toContain("connectwisemcp.funcshun.com");
    expect(readme).not.toContain("CLOUDFLARE_TUNNEL_TOKEN");
    expect(exampleEnvironment).toContain("SERVER_URL=http://127.0.0.1:8000");
    expect(exampleEnvironment).toContain(
      "MCP_RESOURCE_URL=http://127.0.0.1:8000",
    );
    expect(exampleEnvironment).toContain("CLOUDFLARE_TUNNEL_TOKEN=\n");
    expect(exampleEnvironment).not.toContain("connectwisemcp.funcshun.com");
    expect(exampleEnvironment).toContain(
      "approved, time-bounded rollback procedure",
    );
  });

  it("keeps legacy client guides inside the controlled rollback boundary", async () => {
    const guidePaths = [
      "claude-setup.md",
      "chatgpt-connector.md",
      "n8n-setup.md",
      "copilot-studio-azure.md",
    ];
    const guides = await Promise.all(
      guidePaths.map(async (path) => ({
        path,
        content: await readFile(
          new URL(`../docs/${path}`, import.meta.url),
          "utf8",
        ),
      })),
    );

    for (const { path, content } of guides) {
      expect(content, path).toContain("cutover-rollback-runbook.md");
      expect(content, path).toContain("verified canonical `main` artifact");
      expect(content, path).not.toContain("connectwisemcp.funcshun.com");
      expect(content, path).not.toContain("CLOUDFLARE_TUNNEL_TOKEN");
      expect(content, path).not.toMatch(/docker compose up -d --build\s*$/mu);
      expect(content, path).not.toMatch(/docker\s+(?:build|push)\b/u);
      for (const command of content.matchAll(/docker compose up[^\n]*/gu)) {
        expect(command[0], path).toMatch(/(?:^|\s)mcp-gateway(?:\s|$)/u);
      }
      for (const url of content.matchAll(
        /https?:\/\/[^\s`)]+\/(?:sse|mcp)\b/gu,
      )) {
        expect(url[0], path).toMatch(
          /^http:\/\/127\.0\.0\.1(?::\d+)?\/(?:sse|mcp)\b/u,
        );
      }
    }

    const claudeGuide = guides.find(({ path }) => path === "claude-setup.md");
    expect(claudeGuide?.content).toContain(
      "docker compose up -d --build mcp-gateway",
    );
    expect(claudeGuide?.content).toContain(
      "Do not attach a tunnel or public route",
    );

    for (const path of [
      "chatgpt-connector.md",
      "n8n-setup.md",
      "copilot-studio-azure.md",
    ]) {
      const guide = guides.find((entry) => entry.path === path);
      expect(guide?.content, path).not.toContain("docker compose up");
    }
  });

  it("keeps local legacy credential artifacts out of version control", () => {
    for (const path of [
      "deploy/cwm-mcp/credentials.json",
      "deploy/http-gateway/local-credentials.json",
    ]) {
      const result = spawnSync("git", ["check-ignore", "--verbose", path], {
        cwd: new URL("../", import.meta.url),
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trimEnd().endsWith(`\t${path}`)).toBe(true);
    }
  });

  it("blocks accidental publication of the legacy rollback package", async () => {
    const [legacyPackage, deploymentFiles] = await Promise.all([
      readJson("../deploy/cwm-mcp/package.json"),
      readdir(new URL("../deploy/", import.meta.url), { recursive: true }),
    ]);
    const nestedWorkflows = deploymentFiles.filter((path) =>
      /(?:^|\/)\.github\/workflows\//u.test(path),
    );

    expect(legacyPackage.private).toBe(true);
    expect(legacyPackage.scripts?.prepublishOnly).toBe(
      "node -e \"process.exitCode=1; console.error('Legacy rollback package is not publishable')\"",
    );
    expect(nestedWorkflows).toEqual([]);
  });
});

describe("legacy rollback image security", () => {
  it("smoke-tests the digest-pinned cloudflared image rendered from Compose", async () => {
    const [workflow, compose, cloudflaredSmoke, gatewaySmoke] =
      await Promise.all([
        readFile(
          new URL("../.github/workflows/legacy-oauth-ci.yml", import.meta.url),
          "utf8",
        ),
        readFile(
          new URL("../deploy/http-gateway/docker-compose.yml", import.meta.url),
          "utf8",
        ),
        readFile(
          new URL(
            "../deploy/http-gateway/tests/smoke_cloudflared_read_only.sh",
            import.meta.url,
          ),
          "utf8",
        ),
        readFile(
          new URL(
            "../deploy/http-gateway/tests/smoke_rollback_image.sh",
            import.meta.url,
          ),
          "utf8",
        ),
      ]);
    const imagePattern = /cloudflare\/cloudflared:latest@sha256:[0-9a-f]{64}/gu;
    const composeConfig = parseYaml(compose);

    expect(compose.match(imagePattern)).toHaveLength(1);
    expect(composeConfig.services["mcp-gateway"].user).toBe("10001:10001");
    expect(composeConfig.services.cloudflared.user).toBe("65532:65532");
    expect(workflow.match(imagePattern)).toBeNull();
    expect(workflow).toContain(
      'cloudflared_image="$(python -c \'import json, sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["services"]["cloudflared"]["image"])\' /tmp/rollback-compose.json)"',
    );
    expect(workflow).toContain('docker pull "$cloudflared_image"');
    expect(workflow).toContain(
      'docker run --rm --cap-drop ALL --security-opt no-new-privileges:true --read-only "$cloudflared_image" --version',
    );
    expect(workflow).toContain(
      'bash deploy/http-gateway/tests/smoke_cloudflared_read_only.sh "$cloudflared_image"',
    );
    expect(cloudflaredSmoke).toContain("--read-only");
    expect(cloudflaredSmoke).toContain('expected_user="65532:65532"');
    expect(cloudflaredSmoke).toContain('--user "$expected_user"');
    expect(cloudflaredSmoke).toContain("{{.Config.User}}");
    expect(gatewaySmoke).toContain("--user 10001:10001");
    expect(gatewaySmoke).toContain('[[ "$runtime_uid" != "10001" ]]');
    expect(gatewaySmoke).toContain("--request POST");
    expect(gatewaySmoke).toContain(
      'static_token="ci-only-static-token-000000000000000000000000"',
    );
    expect(gatewaySmoke).toContain('--env MCP_STATIC_TOKEN="$static_token"');
    expect(gatewaySmoke).toContain(
      '--header "Authorization: Bearer ${static_token}"',
    );
    expect(gatewaySmoke).toContain("--max-filesize 65536");
    expect(gatewaySmoke).toContain('--dump-header "$authenticated_headers"');
    expect(gatewaySmoke).toContain('\"method\":\"initialize\"');
    expect(gatewaySmoke).toContain('payload.get("jsonrpc") == "2.0"');
    expect(gatewaySmoke).toContain('payload.get("id") == 1');
    expect(gatewaySmoke).toContain(
      'result.get("protocolVersion") == "2025-06-18"',
    );
    expect(gatewaySmoke).toContain(
      'not in {"application/json", "text/event-stream"}',
    );
    expect(gatewaySmoke).toContain(
      'isinstance(result.get("capabilities"), dict)',
    );
    expect(gatewaySmoke).toContain(
      'fail_with_logs "$container" "Rollback image returned an invalid authenticated MCP initialize response."',
    );
    expect(gatewaySmoke).not.toContain('cat "$authenticated_body"');
    expect(gatewaySmoke).not.toContain('cat "$authenticated_headers"');
    expect(cloudflaredSmoke).toContain('"$image" tunnel run');
    expect(cloudflaredSmoke).toContain(
      "cloudflared tunnel command remained running with a read-only root filesystem.",
    );
  });

  it("blocks packaging when the retained cloudflared image has fixable severe vulnerabilities", async () => {
    const workflow = await readFile(
      new URL("../.github/workflows/legacy-oauth-ci.yml", import.meta.url),
      "utf8",
    );
    const pullOffset = workflow.indexOf('docker pull "$cloudflared_image"');
    const tagOffset = workflow.indexOf(
      'docker tag "$cloudflared_image" connectwise-legacy-cloudflared-ci',
    );
    const captureOffset = workflow.indexOf(
      "cloudflared_image_id=$(docker image inspect --format '{{.Id}}' \"$cloudflared_image\")",
    );
    const outputOffset = workflow.indexOf(
      'printf \'image-id=%s\\n\' "$cloudflared_image_id" >> "$GITHUB_OUTPUT"',
    );
    const scanOffset = workflow.indexOf(
      "- name: Scan cloudflared rollback image for fixable severe vulnerabilities",
    );
    const identityOffset = workflow.indexOf(
      "- name: Verify scanned cloudflared image identity",
    );
    const buildOffset = workflow.indexOf("- name: Build rollback image");
    const packageOffset = workflow.indexOf(
      "- name: Package the verified rollback image",
    );
    const verifyArtifactOffset = workflow.indexOf(
      "- name: Verify packaged rollback artifact bindings and checksum",
    );
    const scanStep = workflow.slice(scanOffset, identityOffset);
    const identityStep = workflow.slice(identityOffset, buildOffset);
    const packageStep = workflow.slice(packageOffset, verifyArtifactOffset);

    expect(pullOffset).toBeGreaterThan(-1);
    expect(captureOffset).toBeGreaterThan(pullOffset);
    expect(tagOffset).toBeGreaterThan(captureOffset);
    expect(outputOffset).toBeGreaterThan(tagOffset);
    expect(scanOffset).toBeGreaterThan(outputOffset);
    expect(identityOffset).toBeGreaterThan(scanOffset);
    expect(buildOffset).toBeGreaterThan(identityOffset);
    expect(packageOffset).toBeGreaterThan(buildOffset);
    expect(scanStep).toContain(
      "uses: aquasecurity/trivy-action@ed142fd0673e97e23eac54620cfb913e5ce36c25 # v0.36.0",
    );
    expect(scanStep).toContain("image-ref: connectwise-legacy-cloudflared-ci");
    expect(scanStep).toContain("format: table");
    expect(scanStep).toContain("scanners: vuln");
    expect(scanStep).toContain("vuln-type: os,library");
    expect(scanStep).toContain("severity: HIGH,CRITICAL");
    expect(scanStep).toContain("ignore-unfixed: true");
    expect(scanStep).toContain('exit-code: "1"');
    expect(identityStep).toContain(
      "expected_image_id='${{ steps.cloudflared.outputs.image-id }}'",
    );
    expect(identityStep).toContain('test -n "$expected_image_id"');
    expect(identityStep).toContain(
      'test "$(docker image inspect --format \'{{.Id}}\' connectwise-legacy-cloudflared-ci)" = "$expected_image_id"',
    );
    expect(packageStep).toContain(
      "expected_cloudflared_image_id='${{ steps.cloudflared.outputs.image-id }}'",
    );
    expect(packageStep).toContain(
      'test "$(docker image inspect --format \'{{.Id}}\' "$cloudflared_image")" = "$expected_cloudflared_image_id"',
    );
    expect(packageStep).toContain(
      'test "$(docker image inspect --format \'{{.Id}}\' "$cloudflared_repository")" = "$expected_cloudflared_image_id"',
    );
    expect(packageStep).toContain(
      "cloudflared_image_id=$expected_cloudflared_image_id",
    );
  });

  it("fails CI on severe findings and retains the exact smoke-tested image", async () => {
    const [workflow, dockerfile, compose] = await Promise.all([
      readFile(
        new URL("../.github/workflows/legacy-oauth-ci.yml", import.meta.url),
        "utf8",
      ),
      readFile(
        new URL("../deploy/http-gateway/Dockerfile", import.meta.url),
        "utf8",
      ),
      readFile(
        new URL("../deploy/http-gateway/docker-compose.yml", import.meta.url),
        "utf8",
      ),
    ]);
    const cloudflaredSbomOffset = workflow.indexOf(
      "- name: Generate cloudflared rollback image CycloneDX SBOM",
    );
    const buildOffset = workflow.indexOf("- name: Build rollback image");
    const scanOffset = workflow.indexOf(
      "- name: Scan rollback image for fixable severe vulnerabilities",
    );
    const sbomOffset = workflow.indexOf(
      "- name: Generate rollback image CycloneDX SBOM",
    );
    const contentValidationOffset = workflow.indexOf(
      "- name: Verify allowlisted rollback image contents",
    );
    const packageOffset = workflow.indexOf(
      "- name: Package the verified rollback image",
    );
    const verifyArtifactOffset = workflow.indexOf(
      "- name: Verify packaged rollback artifact bindings and checksum",
    );
    const reloadOffset = workflow.indexOf(
      "- name: Reload the verified rollback image",
    );
    const smokeOffset = workflow.indexOf(
      "- name: Smoke-test packaged rollback image startup and auth boundary",
    );
    const retainOffset = workflow.indexOf(
      "- name: Retain the verified rollback image",
    );
    const attestJobOffset = workflow.indexOf("\n  attest:\n");
    const checkoutVerifierOffset = workflow.indexOf(
      "- name: Check out rollback artifact verifier",
      attestJobOffset,
    );
    const downloadOffset = workflow.indexOf(
      "- name: Download the verified rollback artifact",
      checkoutVerifierOffset,
    );
    const reverifyOffset = workflow.indexOf(
      "- name: Reverify downloaded rollback artifact",
      downloadOffset,
    );
    const attestOffset = workflow.indexOf(
      "- name: Attest the verified rollback artifact",
      reverifyOffset,
    );
    const retainStep = workflow.slice(retainOffset, attestJobOffset);
    const attestJob = workflow.slice(attestJobOffset);
    const downloadedArtifactStep = workflow.slice(
      downloadOffset,
      reverifyOffset,
    );
    const reverifyStep = workflow.slice(reverifyOffset, attestOffset);
    const attestStep = workflow.slice(attestOffset);
    const artifactFiles = [
      "connectwise-legacy-rollback-image.tar.gz",
      "connectwise-legacy-rollback-cloudflared-image.tar.gz",
      "connectwise-legacy-rollback-image.sha256",
      "connectwise-legacy-rollback-image.json",
      "connectwise-legacy-rollback-image.cdx.json",
      "connectwise-legacy-rollback-cloudflared-image.cdx.json",
      "connectwise-legacy-rollback-compose.yml",
    ];

    expect(cloudflaredSbomOffset).toBeGreaterThan(-1);
    expect(buildOffset).toBeGreaterThan(cloudflaredSbomOffset);
    expect(scanOffset).toBeGreaterThan(buildOffset);
    expect(sbomOffset).toBeGreaterThan(scanOffset);
    expect(contentValidationOffset).toBeGreaterThan(sbomOffset);
    expect(packageOffset).toBeGreaterThan(contentValidationOffset);
    expect(verifyArtifactOffset).toBeGreaterThan(packageOffset);
    expect(reloadOffset).toBeGreaterThan(verifyArtifactOffset);
    expect(smokeOffset).toBeGreaterThan(reloadOffset);
    expect(retainOffset).toBeGreaterThan(smokeOffset);
    expect(attestJobOffset).toBeGreaterThan(retainOffset);
    expect(checkoutVerifierOffset).toBeGreaterThan(attestJobOffset);
    expect(downloadOffset).toBeGreaterThan(checkoutVerifierOffset);
    expect(reverifyOffset).toBeGreaterThan(downloadOffset);
    expect(attestOffset).toBeGreaterThan(reverifyOffset);
    expect(dockerfile).toContain(
      "pip install --no-cache-dir --require-hashes --only-binary=:all: -r /app/requirements.lock",
    );
    expect(workflow).toMatch(/^permissions:\n  contents: read$/mu);
    expect(attestJob).toMatch(
      /^  attest:\n    needs: verify\n    if: github\.ref == 'refs\/heads\/main' && \(github\.event_name == 'push' \|\| github\.event_name == 'schedule' \|\| github\.event_name == 'workflow_dispatch'\)\n    runs-on: ubuntu-24\.04\n    timeout-minutes: 5\n    permissions:\n      contents: read\n      id-token: write\n      attestations: write$/mu,
    );
    expect(workflow).toContain(
      "uses: aquasecurity/trivy-action@ed142fd0673e97e23eac54620cfb913e5ce36c25 # v0.36.0",
    );
    expect(workflow).toContain("image-ref: connectwise-legacy-rollback-ci");
    expect(workflow).toContain("scanners: vuln");
    expect(workflow).toContain("vuln-type: os,library");
    expect(workflow).toContain("severity: HIGH,CRITICAL");
    expect(workflow).toContain("ignore-unfixed: true");
    expect(workflow).toContain('exit-code: "1"');
    expect(workflow).toContain("format: cyclonedx");
    expect(workflow).toContain(
      "output: connectwise-legacy-rollback-image.cdx.json",
    );
    expect(workflow).toContain(
      "output: connectwise-legacy-rollback-cloudflared-image.cdx.json",
    );
    expect(workflow).toContain(
      "cloudflared_sbom_sha256=$(sha256sum \"$cloudflared_sbom\" | cut -d ' ' -f 1)",
    );
    expect(workflow).toContain(
      "sbom_sha256=$(sha256sum \"$sbom\" | cut -d ' ' -f 1)",
    );
    expect(workflow).toContain(
      'git diff --exit-code "$GITHUB_SHA" -- deploy/http-gateway/docker-compose.yml',
    );
    expect(workflow).toContain(
      'cp deploy/http-gateway/docker-compose.yml "$compose"',
    );
    expect(workflow).toContain(
      'docker compose --env-file deploy/http-gateway/.env --file "$compose" --project-directory deploy/http-gateway config --format json > /tmp/packaged-rollback-compose.json',
    );
    expect(workflow).toContain(
      "python deploy/http-gateway/tests/verify_compose_secret_isolation.py /tmp/packaged-rollback-compose.json",
    );
    expect(workflow).toContain(
      "compose_sha256=$(sha256sum \"$compose\" | cut -d ' ' -f 1)",
    );
    expect(workflow).toContain(
      "docker save connectwise-legacy-rollback-ci | gzip -n -9",
    );
    expect(workflow).toContain(
      'docker save "$cloudflared_repository" | gzip -n -9 > "$cloudflared_archive"',
    );
    expect(workflow).toContain(
      "image_id=$(docker image inspect --format '{{.Id}}' connectwise-legacy-rollback-ci)",
    );
    expect(workflow).toContain(
      "cloudflared_image_id=$expected_cloudflared_image_id",
    );
    expect(workflow).toContain(
      "archive_sha256=$(sha256sum \"$archive\" | cut -d ' ' -f 1)",
    );
    expect(workflow).toContain(
      "cloudflared_archive_sha256=$(sha256sum \"$cloudflared_archive\" | cut -d ' ' -f 1)",
    );
    expect(workflow).toContain("printf '%s  %s\\n%s  %s\\n' \\");
    for (const manifestBinding of [
      '"schemaVersion":5',
      '"releaseCommit":"%s"',
      '"workflowRunId":"%s"',
      '"imageRepository":"connectwise-legacy-rollback-ci"',
      '"imageId":"%s"',
      '"archive":"%s"',
      '"archiveSha256":"%s"',
      '"cloudflaredImage":"%s"',
      '"cloudflaredImageId":"%s"',
      '"cloudflaredArchive":"%s"',
      '"cloudflaredArchiveSha256":"%s"',
      '"sbom":"%s"',
      '"sbomSha256":"%s"',
      '"cloudflaredSbom":"%s"',
      '"cloudflaredSbomSha256":"%s"',
      '"compose":"%s"',
      '"composeSha256":"%s"',
      '"$GITHUB_SHA" "$GITHUB_RUN_ID" "$image_id" "$archive" "$archive_sha256" \\',
      '"$cloudflared_image" "$cloudflared_image_id" "$cloudflared_archive" "$cloudflared_archive_sha256" \\',
      '"$sbom" "$sbom_sha256" "$cloudflared_sbom" "$cloudflared_sbom_sha256" "$compose" "$compose_sha256" > "$manifest"',
    ]) {
      expect(workflow).toContain(manifestBinding);
    }
    expect(workflow).toContain(
      "python deploy/http-gateway/tests/verify_rollback_artifact.py",
    );
    expect(workflow).toContain('. "$GITHUB_SHA" "$GITHUB_RUN_ID"');
    expect(workflow).toContain(
      "docker image rm connectwise-legacy-rollback-ci",
    );
    expect(workflow).toContain('docker image rm "$cloudflared_repository"');
    expect(workflow).toContain('docker image rm "$cloudflared_image"');
    expect(workflow).toContain(
      "gzip -dc connectwise-legacy-rollback-image.tar.gz | docker load",
    );
    expect(workflow).toContain(
      "gzip -dc connectwise-legacy-rollback-cloudflared-image.tar.gz | docker load",
    );
    expect(workflow).toContain(
      'test "$(docker image inspect --format \'{{.Id}}\' connectwise-legacy-rollback-ci)" = "$image_id"',
    );
    expect(workflow).toContain(
      'test "$(docker image inspect --format \'{{.Id}}\' "$cloudflared_repository")" = "$cloudflared_image_id"',
    );
    expect(workflow).toContain(
      'docker run --rm --cap-drop ALL --security-opt no-new-privileges:true --read-only "$cloudflared_repository" --version',
    );
    expect(workflow).toContain(
      'bash deploy/http-gateway/tests/smoke_cloudflared_read_only.sh "$cloudflared_repository"',
    );
    expect(attestJob).toContain(
      "uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
    );
    expect(attestJob).toContain("ref: ${{ github.sha }}");
    expect(attestJob).toContain("persist-credentials: false");
    expect(attestJob).toContain(
      "uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2",
    );
    expect(attestJob).toContain(
      "name: legacy-rollback-image-${{ github.sha }}",
    );
    expect(downloadedArtifactStep).toContain("path: release-evidence/rollback");
    expect(downloadedArtifactStep).not.toContain("actions/attest@");
    expect(reverifyStep).toContain(
      "python deploy/http-gateway/tests/verify_rollback_artifact.py",
    );
    expect(reverifyStep).toContain(
      'release-evidence/rollback "$GITHUB_SHA" "$GITHUB_RUN_ID"',
    );
    expect(reverifyStep).not.toContain("actions/attest@");
    expect(attestStep).toContain(
      "uses: actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4.2.2",
    );
    const subjectBlock = `          subject-path: |\n${artifactFiles
      .map((file) => `            release-evidence/rollback/${file}`)
      .join("\n")}\n`;
    expect(attestStep.endsWith(subjectBlock)).toBe(true);
    expect(attestStep.match(/subject-path: \|/gu)).toHaveLength(1);
    expect(retainStep).toContain(
      "uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
    );
    expect(retainStep).toContain(
      "if: github.ref == 'refs/heads/main' && (github.event_name == 'push' || github.event_name == 'schedule' || github.event_name == 'workflow_dispatch')",
    );
    const retainedPathBlock = `          path: |\n${artifactFiles
      .map((file) => `            ${file}`)
      .join("\n")}\n          if-no-files-found: error`;
    expect(retainStep).toContain(retainedPathBlock);
    expect(retainStep.match(/path: \|/gu)).toHaveLength(1);
    expect(retainStep).toContain("retention-days: 90");
    expect(dockerfile).toMatch(
      /^FROM python:3\.12-slim@sha256:[0-9a-f]{64}$/mu,
    );
    expect(compose).toContain(
      "image: ${MCP_GATEWAY_IMAGE:-connectwise-legacy-rollback-local}",
    );
  });
});

describe("staging deployment configuration", () => {
  it("uses only the lock-installed Wrangler in the staging runbook", async () => {
    const document = await readFile(
      new URL("../docs/cloudflare-workers-staging-howto.md", import.meta.url),
      "utf8",
    );
    const localWrangler = "node node_modules/wrangler/bin/wrangler.js";
    const expectedDirectCommands = [
      `${localWrangler} deploy --env staging --keep-vars --dry-run --outdir dist-staging`,
      `${localWrangler} whoami`,
      `${localWrangler} kv namespace list`,
      `${localWrangler} kv namespace list`,
    ];
    const bashLines = [...document.matchAll(/```bash\n([\s\S]*?)```/gu)]
      .flatMap((match) => match[1].split("\n"))
      .map((line) => line.trim())
      .filter(Boolean);
    const directWranglerCommands = bashLines.filter((line) =>
      line.includes("node_modules/wrangler/bin/wrangler.js"),
    );
    const packageOrBareWrangler =
      /^(?:npx(?:\s+--\S+)*\s+wrangler(?:\s|$)|npm\s+exec(?:\s+--\S+)*\s+wrangler(?:\s|$)|pnpm\s+(?:exec|dlx)\s+wrangler(?:\s|$)|yarn\s+(?:exec|dlx)\s+wrangler(?:\s|$)|bunx\s+wrangler(?:\s|$)|wrangler(?:\s|$))/u;

    expect(directWranglerCommands).toEqual(expectedDirectCommands);
    expect(
      bashLines.filter((line) => packageOrBareWrangler.test(line)),
    ).toEqual([]);
    expect(document).toContain(
      "never let a package runner download or execute a registry package after Cloudflare authentication is available",
    );
    expect(document).toContain(
      "does not replace the retained deployment bootstrap or the hardened secret-entry launcher",
    );
  });

  it("uses an independently retained authenticated launcher for staging secret entry", async () => {
    const [documents, launcher, launcherStat, bootstrap, bootstrapStat] =
      await Promise.all([
        Promise.all(
          ["v2-foundation.md", "cloudflare-workers-staging-howto.md"].map(
            (file) =>
              readFile(new URL(`../docs/${file}`, import.meta.url), "utf8"),
          ),
        ),
        readFile(
          new URL("../scripts/put-staging-secret.sh", import.meta.url),
          "utf8",
        ),
        stat(new URL("../scripts/put-staging-secret.sh", import.meta.url)),
        readFile(
          new URL(
            "../scripts/bootstrap-verified-secret-entry.sh",
            import.meta.url,
          ),
          "utf8",
        ),
        stat(
          new URL(
            "../scripts/bootstrap-verified-secret-entry.sh",
            import.meta.url,
          ),
        ),
      ]);
    const secretCommandPrefix =
      "DEPLOY_NODE_PATH=/absolute/path/to/reviewed/node /approved/operator/bootstrap-verified-secret-entry.sh ";

    for (const document of documents) {
      const secretCommands = document
        .split("\n")
        .filter((line) => line.startsWith(secretCommandPrefix));
      expect(secretCommands).toHaveLength(4);
      expect(document).toContain("STAGING_SECRET_LAUNCHER_SHA256");
      expect(document).toContain("DEPLOY_NODE_SHA256");
      expect(document).toContain("bootstrap-verified-secret-entry.sh");
      expect(document).toContain(
        "Never execute `scripts/put-staging-secret.sh` directly",
      );
      expect(document).not.toContain(
        "node node_modules/wrangler/bin/wrangler.js secret put",
      );
    }
    expect(documents[0]).toContain(
      "Production secret entry requires the separate approved production procedure",
    );
    expect(bootstrap).toContain("STAGING_SECRET_LAUNCHER_SHA256");
    expect(bootstrap).toContain("${!LD_@} ${!DYLD_@}");
    expect(bootstrap).toContain(
      "openSync(launcher, constants.O_RDONLY | constants.O_NOFOLLOW)",
    );
    expect(bootstrap).toContain(
      'spawnSync("/bin/sh", ["-s", "--", secretName]',
    );
    expect(launcher).toContain(
      'if [ "${NODE_OPTIONS+x}" = x ] || [ "${NODE_PATH+x}" = x ]; then',
    );
    expect(launcher).toContain('case "$0" in');
    expect(launcher).toContain(
      "must receive authenticated bytes over standard input from the independently retained bootstrap",
    );
    expect(launcher).toContain("CLOUDFLARE_API_BASE_URL");
    expect(launcher).toContain("HTTPS_PROXY");
    expect(launcher).toContain("NODE_EXTRA_CA_CERTS");
    expect(launcher).toContain(
      'import(`data:text/javascript;base64,${bytes.toString("base64")}`)',
    );
    expect(launcher).toContain("STAGING_INTEGRITY_SHA256");
    expect(launcher).not.toContain("node_modules/wrangler");
    expect(launcherStat.mode & 0o111).toBe(0);
    expect(bootstrapStat.mode & 0o111).not.toBe(0);
  });

  it("exercises the verified staging artifact without deploying it", async () => {
    const workflow = await readFile(
      new URL("../.github/workflows/v2-ci.yml", import.meta.url),
      "utf8",
    );
    const checkOffset = workflow.indexOf("      - run: npm run check");
    const stagingDryRunOffset = workflow.indexOf(
      "      - name: Exercise verified staging deployment path",
    );
    const productionPullRequestOffset = workflow.indexOf(
      "      - name: Exercise production artifact path on pull requests",
    );
    const productionDryRunOffset = workflow.indexOf(
      "      - name: Exercise verified production dry-run path",
    );
    const nextStepOffset = workflow.indexOf(
      "\n      - ",
      stagingDryRunOffset + 1,
    );
    const stagingDryRunStep = workflow.slice(
      stagingDryRunOffset,
      nextStepOffset === -1 ? undefined : nextStepOffset,
    );
    const productionPullRequestStep = workflow.slice(
      productionPullRequestOffset,
      productionDryRunOffset,
    );
    const productionDryRunStep = workflow.slice(productionDryRunOffset);

    expect(checkOffset).toBeGreaterThan(-1);
    expect(stagingDryRunOffset).toBeGreaterThan(checkOffset);
    expect(productionPullRequestOffset).toBeGreaterThan(stagingDryRunOffset);
    expect(productionDryRunOffset).toBeGreaterThan(productionPullRequestOffset);
    expect(stagingDryRunStep).toContain(
      "STAGING_RELEASE_SHA: ${{ github.sha }}",
    );
    expect(stagingDryRunStep).toContain(
      "run: node scripts/staging-bundle-integrity.mjs dry-run",
    );
    expect(stagingDryRunStep).not.toContain(
      "staging-bundle-integrity.mjs deploy",
    );
    expect(productionPullRequestStep).toContain(
      "if: github.event_name == 'pull_request'",
    );
    expect(productionPullRequestStep).toContain(
      "PRODUCTION_RELEASE_SHA: ${{ github.sha }}",
    );
    expect(productionPullRequestStep).toMatch(
      /npm run build:production\n\s+node scripts\/staging-bundle-integrity\.mjs dry-run production/u,
    );
    expect(productionPullRequestStep).not.toContain("git remote set-url");
    expect(productionPullRequestStep).not.toContain("dry-run:production");
    expect(productionPullRequestStep).not.toContain(
      "staging-bundle-integrity.mjs deploy",
    );
    expect(productionDryRunStep).toContain(
      "if: github.event_name != 'pull_request'",
    );
    expect(productionDryRunStep).toContain(
      "PRODUCTION_RELEASE_SHA: ${{ github.sha }}",
    );
    expect(productionDryRunStep).not.toContain("STAGING_RELEASE_SHA");
    expect(productionDryRunStep).toContain(
      "git remote set-url origin https://github.com/luckyludev/ConnectwiseMCP.git",
    );
    expect(productionDryRunStep).toContain("npm run dry-run:production");
    expect(productionDryRunStep).not.toContain(
      "staging-bundle-integrity.mjs deploy",
    );
  });

  it("retains and attests canonical V2 release evidence", async () => {
    const [workflow, stagingHowto, runbook, stagingChecklist] =
      await Promise.all([
        readFile(
          new URL("../.github/workflows/v2-ci.yml", import.meta.url),
          "utf8",
        ),
        readFile(
          new URL(
            "../docs/cloudflare-workers-staging-howto.md",
            import.meta.url,
          ),
          "utf8",
        ),
        readFile(
          new URL("../docs/cutover-rollback-runbook.md", import.meta.url),
          "utf8",
        ),
        readFile(
          new URL(
            "../docs/v2-staging-acceptance-checklist.md",
            import.meta.url,
          ),
          "utf8",
        ),
      ]);
    const stagingDryRunOffset = workflow.indexOf(
      "      - name: Exercise verified staging deployment path",
    );
    const sbomOffset = workflow.indexOf(
      "      - name: Generate V2 CycloneDX SBOM",
    );
    const stageStagingOffset = workflow.indexOf(
      "      - name: Stage verified staging release evidence",
    );
    const retainStagingOffset = workflow.indexOf(
      "      - name: Retain verified staging release evidence",
    );
    const productionDryRunOffset = workflow.indexOf(
      "      - name: Exercise verified production dry-run path",
    );
    const stageProductionOffset = workflow.indexOf(
      "      - name: Stage verified production release evidence",
    );
    const retainProductionOffset = workflow.indexOf(
      "      - name: Retain verified production release evidence",
    );
    const attestJobOffset = workflow.indexOf("\n  attest:\n");
    const checkoutVerifierOffset = workflow.indexOf(
      "      - name: Check out attestation verifier",
      attestJobOffset,
    );
    const downloadStagingOffset = workflow.indexOf(
      "      - name: Download verified staging release evidence",
      checkoutVerifierOffset,
    );
    const downloadProductionOffset = workflow.indexOf(
      "      - name: Download verified production release evidence",
      downloadStagingOffset,
    );
    const reverifyOffset = workflow.indexOf(
      "      - name: Reverify downloaded release evidence",
      downloadProductionOffset,
    );
    const attestStagingOffset = workflow.indexOf(
      "      - name: Attest verified staging release evidence",
      reverifyOffset,
    );
    const attestProductionOffset = workflow.indexOf(
      "      - name: Attest verified production release evidence",
      attestStagingOffset,
    );
    const canonicalRunCondition =
      "if: github.ref == 'refs/heads/main' && (github.event_name == 'push' || github.event_name == 'schedule' || github.event_name == 'workflow_dispatch')";
    const uploadAction =
      "uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2";
    const downloadAction =
      "uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2";
    const attestAction =
      "uses: actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4.2.2";

    expect(stagingDryRunOffset).toBeGreaterThan(-1);
    expect(sbomOffset).toBeGreaterThan(stagingDryRunOffset);
    expect(stageStagingOffset).toBeGreaterThan(sbomOffset);
    expect(retainStagingOffset).toBeGreaterThan(stageStagingOffset);
    expect(productionDryRunOffset).toBeGreaterThan(retainStagingOffset);
    expect(stageProductionOffset).toBeGreaterThan(productionDryRunOffset);
    expect(retainProductionOffset).toBeGreaterThan(stageProductionOffset);
    expect(attestJobOffset).toBeGreaterThan(retainProductionOffset);
    expect(checkoutVerifierOffset).toBeGreaterThan(attestJobOffset);
    expect(downloadStagingOffset).toBeGreaterThan(checkoutVerifierOffset);
    expect(downloadProductionOffset).toBeGreaterThan(downloadStagingOffset);
    expect(reverifyOffset).toBeGreaterThan(downloadProductionOffset);
    expect(attestStagingOffset).toBeGreaterThan(reverifyOffset);
    expect(attestProductionOffset).toBeGreaterThan(attestStagingOffset);
    const sbomStep = workflow.slice(sbomOffset, stageStagingOffset);
    const stageStagingStep = workflow.slice(
      stageStagingOffset,
      retainStagingOffset,
    );
    const retainStagingStep = workflow.slice(
      retainStagingOffset,
      productionDryRunOffset,
    );
    const stageProductionStep = workflow.slice(
      stageProductionOffset,
      retainProductionOffset,
    );
    const retainProductionStep = workflow.slice(
      retainProductionOffset,
      attestJobOffset,
    );
    const checkoutVerifierStep = workflow.slice(
      checkoutVerifierOffset,
      downloadStagingOffset,
    );
    const downloadStagingStep = workflow.slice(
      downloadStagingOffset,
      downloadProductionOffset,
    );
    const downloadProductionStep = workflow.slice(
      downloadProductionOffset,
      reverifyOffset,
    );
    const reverifyStep = workflow.slice(reverifyOffset, attestStagingOffset);
    const attestStagingStep = workflow.slice(
      attestStagingOffset,
      attestProductionOffset,
    );
    const attestProductionStep = workflow.slice(attestProductionOffset);

    expect(sbomStep).toContain(canonicalRunCondition);
    expect(sbomStep).toContain(
      'npm sbom --sbom-format=cyclonedx > "${{ runner.temp }}/connectwise-v2-release.cdx.json"',
    );
    expect(sbomStep).toContain("sbom.bomFormat!=='CycloneDX'");
    expect(sbomStep).toContain(
      'node scripts/normalize-v2-sbom.mjs "${{ runner.temp }}/connectwise-v2-release.cdx.json" package-lock.json',
    );
    expect(stageStagingStep).toContain(canonicalRunCondition);
    expect(stageStagingStep).toContain(
      'mkdir -p "${{ runner.temp }}/release-evidence/staging"',
    );
    expect(retainStagingStep).toContain(canonicalRunCondition);
    expect(retainStagingStep).toContain(uploadAction);
    expect(retainStagingStep).toContain(
      "path: ${{ runner.temp }}/release-evidence/staging",
    );
    expect(retainStagingStep).toContain("retention-days: 90");
    expect(stageProductionStep).toContain(canonicalRunCondition);
    expect(stageProductionStep).toContain(
      'mkdir -p "${{ runner.temp }}/release-evidence/production"',
    );
    expect(retainProductionStep).toContain(canonicalRunCondition);
    expect(retainProductionStep).toContain(uploadAction);
    expect(retainProductionStep).toContain(
      "path: ${{ runner.temp }}/release-evidence/production",
    );
    expect(retainProductionStep).toContain("retention-days: 90");
    expect(checkoutVerifierStep).toContain(
      "uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
    );
    expect(checkoutVerifierStep).toContain("ref: ${{ github.sha }}");
    expect(checkoutVerifierStep).toContain("persist-credentials: false");
    expect(downloadStagingStep).toContain(downloadAction);
    expect(downloadStagingStep).toContain(
      "name: v2-staging-release-${{ github.sha }}",
    );
    expect(downloadProductionStep).toContain(downloadAction);
    expect(downloadProductionStep).toContain(
      "name: v2-production-release-${{ github.sha }}",
    );
    expect(reverifyStep).toContain(
      'node scripts/verify-v2-release-evidence.mjs release-evidence/staging staging "$GITHUB_SHA"',
    );
    expect(reverifyStep).toContain(
      'node scripts/verify-v2-release-evidence.mjs release-evidence/production production "$GITHUB_SHA"',
    );
    expect(attestStagingStep).toContain(attestAction);
    expect(attestProductionStep).toContain(attestAction);
    expect(workflow.split(canonicalRunCondition)).toHaveLength(7);
    expect(workflow.split(uploadAction)).toHaveLength(3);
    expect(workflow.split(downloadAction)).toHaveLength(3);
    expect(workflow.split(attestAction)).toHaveLength(3);
    expect(workflow).toMatch(
      /^  attest:\n    needs: verify\n    if: github\.ref == 'refs\/heads\/main' && \(github\.event_name == 'push' \|\| github\.event_name == 'schedule' \|\| github\.event_name == 'workflow_dispatch'\)\n    runs-on: ubuntu-24\.04\n    timeout-minutes: 5\n    permissions:\n      contents: read\n      id-token: write\n      attestations: write$/mu,
    );

    for (const target of ["staging", "production"]) {
      const manifest = `${target}-bundle-manifest.json`;
      const sbom = `connectwise-v2-${target}.cdx.json`;
      const artifact = `v2-${target}-release-\${{ github.sha }}`;
      const evidenceFiles = [
        "index.js",
        manifest,
        `${target}-runtime-inventory.json`,
        "wrangler.jsonc",
        "package-lock.json",
        sbom,
      ];

      const retainStep =
        target === "staging" ? retainStagingStep : retainProductionStep;
      const attestStep =
        target === "staging" ? attestStagingStep : attestProductionStep;

      expect(retainStep).toContain(`name: ${artifact}`);
      expect(retainStep).toContain(
        `path: \${{ runner.temp }}/release-evidence/${target}`,
      );
      expect(retainStep).toContain("retention-days: 90");
      for (const file of evidenceFiles) {
        expect(attestStep).toContain(`release-evidence/${target}/${file}`);
      }
      const stageStep =
        target === "staging" ? stageStagingStep : stageProductionStep;
      expect(stageStep).toContain(
        `node scripts/verify-v2-release-evidence.mjs "\${{ runner.temp }}/release-evidence/${target}" ${target} "\${{ github.sha }}"`,
      );
    }
    expect(stagingHowto).toContain(
      "`v2-staging-release-<release-commit>` and `v2-production-release-<release-commit>` evidence artifacts for 90 days",
    );
    expect(stagingHowto).toContain(
      "GitHub attestations bind every retained file to the canonical repository and `.github/workflows/v2-ci.yml`",
    );
    expect(stagingHowto).toContain(
      "Retention and attestation provide review evidence only; they do not authorize deployment or permit CI to receive Cloudflare credentials",
    );

    const procedureOffset = stagingHowto.indexOf(
      "### Verify retained V2 release evidence",
    );
    const procedureEnd = stagingHowto.indexOf("\n## 2.", procedureOffset);
    const procedure = stagingHowto.slice(procedureOffset, procedureEnd);
    const procedureDownloadOffset = procedure.indexOf("gh run download");
    const procedureAttestationOffset = procedure.indexOf(
      "gh attestation verify",
    );
    const procedureOfflineOffset = procedure.indexOf(
      "npm run verify:v2-evidence --",
    );

    expect(procedureOffset).toBeGreaterThan(-1);
    expect(procedureEnd).toBeGreaterThan(procedureOffset);
    expect(procedure).toContain("set -euo pipefail");
    expect(procedure).toContain("umask 077");
    expect(procedure).toContain(
      '[[ "$FULL_RELEASE_COMMIT" =~ ^[0-9a-f]{40}$ ]] || exit 1',
    );
    expect(procedure).toContain(
      '[[ "$SUCCESSFUL_MAIN_RUN_ID" =~ ^[1-9][0-9]*$ ]] || exit 1',
    );
    expect(procedure).toContain(
      'artifact_dir=$(mktemp -d "/tmp/connectwise-v2-${RELEASE_TARGET}-evidence.XXXXXXXX")',
    );
    expect(procedure).toContain(
      '--name "v2-${RELEASE_TARGET}-release-${FULL_RELEASE_COMMIT}"',
    );
    for (const file of [
      "index.js",
      "staging-bundle-manifest.json",
      "staging-runtime-inventory.json",
      "connectwise-v2-staging.cdx.json",
      "production-bundle-manifest.json",
      "production-runtime-inventory.json",
      "connectwise-v2-production.cdx.json",
      "wrangler.jsonc",
      "package-lock.json",
    ]) {
      expect(procedure).toContain(file);
    }
    for (const constraint of [
      "--repo luckyludev/ConnectwiseMCP",
      "--signer-workflow luckyludev/ConnectwiseMCP/.github/workflows/v2-ci.yml",
      '--source-digest "$FULL_RELEASE_COMMIT"',
      "--source-ref refs/heads/main",
    ]) {
      expect(procedure).toContain(constraint);
    }
    expect(procedureDownloadOffset).toBeGreaterThan(-1);
    expect(procedureAttestationOffset).toBeGreaterThan(procedureDownloadOffset);
    expect(procedureOfflineOffset).toBeGreaterThan(procedureAttestationOffset);
    expect(runbook).toContain(
      "[retained V2 release-evidence verification procedure](cloudflare-workers-staging-howto.md#verify-retained-v2-release-evidence)",
    );
    expect(runbook).toContain(
      "all twelve successful provenance checks and both offline-verifier results",
    );
    const productionGateOffset = runbook.indexOf(
      "### Production release artifact gate",
    );
    const productionGateEnd = runbook.indexOf(
      "\nComplete immediately before routing production clients:",
      productionGateOffset,
    );
    const productionGate = runbook.slice(
      productionGateOffset,
      productionGateEnd,
    );
    const productionOfflineEvidenceOffset = productionGate.indexOf(
      "both offline-verifier results",
    );
    const runbookProductionDryRunOffset = productionGate.indexOf(
      "npm run dry-run:production",
    );
    const productionCandidateOffset = productionGate.indexOf(
      "--candidate-manifest dist/production-bundle-manifest.json",
      runbookProductionDryRunOffset,
    );
    const productionApprovalOffset = productionGate.indexOf(
      "Record sanitized evidence of the successful commands",
    );
    expect(productionGateOffset).toBeGreaterThan(-1);
    expect(productionGateEnd).toBeGreaterThan(productionGateOffset);
    expect(productionOfflineEvidenceOffset).toBeGreaterThan(-1);
    expect(runbookProductionDryRunOffset).toBeGreaterThan(
      productionOfflineEvidenceOffset,
    );
    expect(productionCandidateOffset).toBeGreaterThan(
      runbookProductionDryRunOffset,
    );
    expect(productionApprovalOffset).toBeGreaterThan(productionCandidateOffset);
    expect(productionGate).toContain(
      '"$artifact_dir" production "$PRODUCTION_RELEASE_SHA"',
    );
    expect(productionGate).toContain(
      "do not let the procedure's exit trap remove that directory before candidate comparison",
    );
    expect(productionGate).toContain(
      "local self-consistency is not sufficient for approval",
    );
    expect(runbook).toContain(
      "successful canonical `v2-ci` run, and verified references to its attested staging and production release-evidence artifacts",
    );
    expect(stagingChecklist).toContain(
      "[retained V2 release-evidence verification procedure](cloudflare-workers-staging-howto.md#verify-retained-v2-release-evidence)",
    );
    expect(stagingChecklist).toContain(
      "Require GitHub attestation verification for all six retained files and `npm run verify:v2-evidence -- <downloaded-directory> staging <release-commit>` to pass",
    );
    expect(stagingChecklist).toContain(
      "require the same credentialless verifier to pass again with `--candidate-manifest dist/staging-bundle-manifest.json`",
    );
    expect(stagingChecklist).toContain(
      "Missing, expired, substituted, unverifiable, or candidate-mismatched evidence blocks staging acceptance",
    );
    const preparationOffset = stagingHowto.indexOf("npm run prepare:staging");
    const candidateVerificationOffset = stagingHowto.indexOf(
      "--candidate-manifest dist/staging-bundle-manifest.json",
      preparationOffset,
    );
    const bootstrapCopyOffset = stagingHowto.indexOf(
      "install -m 0500 scripts/bootstrap-verified-deployment.sh",
      preparationOffset,
    );
    expect(candidateVerificationOffset).toBeGreaterThan(preparationOffset);
    expect(bootstrapCopyOffset).toBeGreaterThan(candidateVerificationOffset);
    expect(stagingHowto).toContain(
      "target, release commit, bundle bytes, reviewed configuration, and lockfile size/digest must match",
    );
  });

  it("disables dependency lifecycle scripts during reviewed installs", async () => {
    const workflowPaths = [
      "../.github/workflows/v2-ci.yml",
      "../.github/workflows/legacy-oauth-ci.yml",
    ];
    const approvedInstallCommands = new Set([
      "npm ci --ignore-scripts",
      "npm ci --prefix deploy/cwm-mcp --ignore-scripts",
    ]);
    const installCommands = [];
    for (const workflowPath of workflowPaths) {
      const workflowSource = await readFile(
        new URL(workflowPath, import.meta.url),
        "utf8",
      );
      const workflow = parseYaml(workflowSource);
      for (const job of Object.values(workflow.jobs)) {
        for (const step of job.steps ?? []) {
          if (typeof step.run !== "string") {
            continue;
          }
          const commandLines = step.run
            .replace(/\\\r?\n\s*/gu, " ")
            .split("\n")
            .map((line) => line.trim())
            .filter((line) =>
              /\bnpm\b.*(?:\bci\b|\binstall\b|(?:^|\s)i(?:\s|$))/u.test(line),
            );
          installCommands.push(...commandLines);
        }
      }
    }
    expect(installCommands).toHaveLength(2);
    for (const command of installCommands) {
      expect(approvedInstallCommands.has(command)).toBe(true);
    }

    const packageJson = await readJson("../package.json");
    const stagingInstallSteps = (packageJson.scripts?.["prepare:staging"] ?? "")
      .split("&&")
      .map((command) => command.trim())
      .filter((command) => /\bnpm (?:ci|install|i)\b/u.test(command));
    expect(stagingInstallSteps).toEqual(["npm ci --ignore-scripts"]);

    const documentation = await Promise.all(
      [
        "../docs/v2-foundation.md",
        "../docs/cloudflare-workers-staging-howto.md",
        "../docs/cutover-rollback-runbook.md",
      ].map((path) => readFile(new URL(path, import.meta.url), "utf8")),
    );
    for (const document of documentation) {
      const commandLines = document
        .split("\n")
        .filter((line) => /\bnpm (?:ci|install|i)\b/u.test(line));
      expect(commandLines.length).toBeGreaterThan(0);
      for (const line of commandLines) {
        if (line.trim().startsWith("npm ")) {
          expect(line.trim()).toBe("npm ci --ignore-scripts");
          continue;
        }
        const inlineCommands = [
          ...line.matchAll(/`([^`]*\bnpm (?:ci|install|i)\b[^`]*)`/gu),
        ];
        expect(inlineCommands.map((match) => match[1])).toEqual([
          "npm ci --ignore-scripts",
        ]);
        expect(line.replaceAll(/`[^`]*`/gu, "")).not.toMatch(
          /\bnpm (?:ci|install|i)\b/u,
        );
      }
    }
  });

  it("preserves remote variables and isolates staging OAuth storage", async () => {
    const [
      config,
      packageJson,
      productionEnvironment,
      stagingHowto,
      stagingChecklist,
      deploymentBootstrap,
      deploymentBootstrapStat,
      deploymentLauncher,
      deploymentLauncherStat,
    ] = await Promise.all([
      readWranglerConfig(),
      readJson("../package.json"),
      readFile(new URL("../config/empty.env", import.meta.url)),
      readFile(
        new URL("../docs/cloudflare-workers-staging-howto.md", import.meta.url),
        "utf8",
      ),
      readFile(
        new URL("../docs/v2-staging-acceptance-checklist.md", import.meta.url),
        "utf8",
      ),
      readFile(
        new URL("../scripts/bootstrap-verified-deployment.sh", import.meta.url),
        "utf8",
      ),
      stat(
        new URL("../scripts/bootstrap-verified-deployment.sh", import.meta.url),
      ),
      readFile(
        new URL("../scripts/deploy-verified-bundle.sh", import.meta.url),
        "utf8",
      ),
      stat(new URL("../scripts/deploy-verified-bundle.sh", import.meta.url)),
    ]);
    const staging = config.env?.staging;
    const stagingOAuthBindings = (staging?.kv_namespaces ?? []).filter(
      ({ binding }) => binding === "OAUTH_KV",
    );
    const productionKvIds = (config.kv_namespaces ?? []).flatMap(
      ({ id, preview_id: previewId }) => [id, previewId].filter(Boolean),
    );

    expect(config.name).toBe("connectwise-mcp-v2");
    expect(config.upload_source_maps).toBe(false);
    expect(staging).not.toHaveProperty("name");
    expect(staging?.workers_dev).toBe(true);
    for (const deploymentTarget of [config, staging]) {
      expect(deploymentTarget).not.toHaveProperty("route");
      expect(deploymentTarget).not.toHaveProperty("routes");
    }
    expect(config).not.toHaveProperty("keep_vars");
    for (const environment of Object.values(config.env ?? {})) {
      expect(environment).not.toHaveProperty("keep_vars");
    }
    expect(staging).not.toHaveProperty("vars");
    expect(packageJson.scripts?.["build:staging"]).toBe(
      "wrangler deploy --env staging --keep-vars --strict --dry-run --outdir dist && node scripts/staging-bundle-integrity.mjs create",
    );
    expect(packageJson.scripts?.["prepare:staging"]).toBe(
      "node scripts/verify-staging-release.mjs && node scripts/verify-npm-version.mjs && npm ci --ignore-scripts && npm run check && node scripts/verify-staging-release.mjs",
    );
    expect(packageJson.scripts?.["deploy:staging"]).toBeUndefined();
    expect(stagingHowto).toContain(
      "STAGING_BUNDLE_SHA256=<approved-bundle-sha256>",
    );
    expect(stagingHowto).toContain(
      "STAGING_CONFIG_SHA256=<approved-configuration-sha256>",
    );
    expect(stagingHowto).toContain(
      "STAGING_LAUNCHER_SHA256=<approved-deployment-launcher-sha256>",
    );
    expect(stagingHowto).toContain(
      "STAGING_INTEGRITY_SHA256=<approved-deployment-entrypoint-sha256>",
    );
    for (const guide of [stagingHowto, stagingChecklist]) {
      expect(guide).toContain("DEPLOY_NODE_SHA256");
      expect(guide).toContain("STAGING_LAUNCHER_SHA256");
      expect(guide).toContain("STAGING_INTEGRITY_SHA256");
      expect(guide).toContain("bootstrap-verified-deployment.sh");
      expect(guide).not.toContain(
        "node scripts/staging-bundle-integrity.mjs deploy",
      );
    }
    expect(stagingChecklist).toContain(
      "Confirm the existing `OAUTH_KV` runtime and preview namespace IDs",
    );
    expect(stagingChecklist).toContain(
      "Do not create or replace either namespace merely because this checklist is being followed",
    );
    expect(stagingChecklist).not.toContain(
      "Create separate staging KV namespaces",
    );
    expect(stagingHowto).toContain(
      "/approved/operator-tools/connectwisemcp-deploy-bootstrap",
    );
    expect(stagingHowto).not.toMatch(
      /^\s+scripts\/deploy-verified-bundle\.sh\s*$/mu,
    );
    expect(stagingHowto).not.toContain("npm run deploy:staging");
    expect(deploymentBootstrap).toContain("STAGING_LAUNCHER_SHA256");
    expect(deploymentBootstrap).toContain("DEPLOY_NODE_SHA256");
    expect(deploymentBootstrap).toContain(
      '/usr/bin/shasum -a 256 "$DEPLOY_NODE_PATH"',
    );
    expect(deploymentBootstrap).toContain(
      "openSync(launcher, constants.O_RDONLY | constants.O_NOFOLLOW)",
    );
    expect(deploymentBootstrap).toContain('spawnSync("/bin/sh", ["-s"],');
    expect(deploymentBootstrap).not.toContain(
      'spawnSync("/bin/sh", [launcher]',
    );
    expect(deploymentBootstrapStat.mode & 0o111).not.toBe(0);
    expect(deploymentLauncher).toContain(
      'if [ "${NODE_OPTIONS+x}" = x ] || [ "${NODE_PATH+x}" = x ] || [ "${NODE_DEBUG+x}" = x ]; then',
    );
    expect(deploymentLauncher).toContain(
      '[ "${LD_AUDIT+x}" = x ] || [ "${GLIBC_TUNABLES+x}" = x ]',
    );
    expect(deploymentLauncher).toContain(
      'if [ -z "${DEPLOY_NODE_PATH:-}" ]; then',
    );
    expect(deploymentLauncher).toContain(
      'import(`data:text/javascript;base64,${bytes.toString("base64")}`)',
    );
    expect(deploymentLauncher).not.toContain(
      '"$DEPLOY_NODE_PATH" "$integrity_path"',
    );
    expect(deploymentLauncherStat.mode & 0o111).toBe(0);
    expect(packageJson.scripts?.["prepare:staging"]).toContain(
      "npm ci --ignore-scripts",
    );
    expect(packageJson.scripts?.["prepare:staging"]).toContain("npm run check");
    expect(productionEnvironment).toHaveLength(0);
    expect(packageJson.scripts?.["build:production"]).toBe(
      'wrangler deploy --env="" --env-file config/empty.env --keep-vars --strict --dry-run --outdir dist && node scripts/staging-bundle-integrity.mjs create production',
    );
    expect(packageJson.scripts?.["dry-run:production"]).toBe(
      "node scripts/verify-staging-release.mjs production && npm run build:production && node scripts/verify-staging-release.mjs production && node scripts/staging-bundle-integrity.mjs dry-run production",
    );
    expect(packageJson.scripts?.["deploy:production"]).toBeUndefined();
    expect(packageJson.scripts?.["build:production"]).not.toContain(
      "--env staging",
    );
    expect(packageJson.scripts?.check).not.toContain("deploy:production");

    expect(stagingOAuthBindings).toHaveLength(1);
    const [stagingKv] = stagingOAuthBindings;
    expect(stagingKv.id).toMatch(/^[0-9a-f]{32}$/u);
    expect(stagingKv.preview_id).toMatch(/^[0-9a-f]{32}$/u);
    expect(stagingKv.preview_id).not.toBe(stagingKv.id);
    expect(productionKvIds).not.toContain(stagingKv.id);
    expect(productionKvIds).not.toContain(stagingKv.preview_id);
  });

  it("requires an executable, evidence-backed cutover rollback plan", async () => {
    const [runbook, checklist, stagingHowto] = await Promise.all([
      readFile(
        new URL("../docs/cutover-rollback-runbook.md", import.meta.url),
        "utf8",
      ),
      readFile(
        new URL("../docs/v2-staging-acceptance-checklist.md", import.meta.url),
        "utf8",
      ),
      readFile(
        new URL("../docs/cloudflare-workers-staging-howto.md", import.meta.url),
        "utf8",
      ),
    ]);

    expect(checklist.match(/\(cutover-rollback-runbook\.md\)/gu)).toHaveLength(
      2,
    );
    expect(stagingHowto).toContain("(cutover-rollback-runbook.md)");
    expect(checklist).toContain(
      "staging release manifest binds the generated regular, non-symlink, single-link `dist/index.js` bytes, reviewed `wrangler.jsonc` bytes, and complete installed deployment-runtime tree",
    );
    expect(checklist).toContain(
      "rejects any altered Wrangler shim or installed runtime file and independently rejects unsafe non-Node deployment environment overrides before invoking Wrangler, then passes only private read-only copies of the verified bundle and configuration bytes to Wrangler",
    );
    for (const requiredSection of [
      "## 1. Required change record",
      "## 2. Measurable rollback triggers",
      "## 3. Preflight gate",
      "## 4. Controlled cutover",
      "## 5. Rollback decision and cutback",
      "## 6. Post-cutback acceptance and abort criteria",
      "## 7. Forward recovery and legacy retirement gate",
      "## 8. Rehearsal evidence",
    ]) {
      expect(runbook).toContain(requiredSection);
    }
    for (const requiredControl of [
      "rollback decision authority",
      "rollback recovery-time objective (RTO)",
      "exact ordered cutback sequence",
      "cutover and recovery cohort definitions",
      "cohort observation intervals",
      "legacy health thresholds",
      "stabilization interval",
      "zero tolerance",
      "If any preflight item fails, abort cutover",
      "approved maximum decision time expires without a decision",
      "Do not delete V2 resources or secrets; preserve evidence",
      "If the RTO or maximum rollback duration is exceeded",
      "Do not alternate targets repeatedly",
      "new focused commit, review, CI run, and staging acceptance cycle",
      "approved production monitoring period",
      "A failed or late rehearsal blocks cutover",
      "non-production rehearsal",
      "legacy-rollback-image-<release-commit>",
      "set -euo pipefail",
      'gh attestation verify "$artifact_file"',
      "--signer-workflow luckyludev/ConnectwiseMCP/.github/workflows/legacy-oauth-ci.yml",
      "--source-digest <FULL_RELEASE_COMMIT>",
      "--source-ref refs/heads/main",
      "python3 <REVIEWED_REPOSITORY_CHECKOUT>/deploy/http-gateway/tests/verify_rollback_artifact.py",
      "umask 077",
      "artifact_dir=$(mktemp -d /tmp/connectwise-rollback-artifact.XXXXXXXX)",
      '--dir "$artifact_dir"',
      "trap 'rm -rf -- \"$artifact_dir\"' EXIT",
      'verified_output_dir="$artifact_dir/verified"',
      'mkdir -m 700 "$verified_output_dir"',
      '--verified-compose-output "$verified_compose"',
      '--verified-archive-output "$verified_archive"',
      '--verified-image-id-output "$verified_image_id"',
      '--verified-cloudflared-archive-output "$verified_cloudflared_archive"',
      '--verified-cloudflared-image-id-output "$verified_cloudflared_image_id"',
      '--verified-cloudflared-image-output "$verified_cloudflared_image"',
      'gzip -dc "$verified_archive" | docker load',
      'gzip -dc "$verified_cloudflared_archive" | docker load',
      'expected_image_id=$(cat "$verified_image_id")',
      'expected_cloudflared_image_id=$(cat "$verified_cloudflared_image_id")',
      'cloudflared_source_image=$(cat "$verified_cloudflared_image")',
      "cloudflared_image=connectwise-legacy-cloudflared-ci",
      'export CLOUDFLARED_IMAGE="$cloudflared_image"',
      '--file "$verified_compose"',
      "--project-directory <REVIEWED_REPOSITORY_CHECKOUT>/deploy/http-gateway",
      "stop cloudflared || exit 1",
      "up -d --no-build --pull never mcp-gateway",
      "create --no-build --pull never cloudflared",
      "actual_cloudflared_image_id=$(docker inspect --format '{{.Image}}' connectwise-mcp-cloudflared)",
      "rm -f -s cloudflared",
      "start cloudflared",
      "Both image-ID comparisons must pass before routing any client",
      "A pull-request merge commit, a failed run, an expired artifact, an unattested file, or a local rebuild is not rollback evidence",
    ]) {
      expect(runbook).toContain(requiredControl);
    }
    const failFastOffset = runbook.indexOf("set -euo pipefail");
    const provenanceOffset = runbook.indexOf(
      'gh attestation verify "$artifact_file"',
    );
    const localVerificationOffset = runbook.indexOf(
      "python3 <REVIEWED_REPOSITORY_CHECKOUT>/deploy/http-gateway/tests/verify_rollback_artifact.py",
    );
    const imageLoadOffset = runbook.indexOf(
      'gzip -dc "$verified_archive" | docker load',
    );
    expect(failFastOffset).toBeGreaterThan(-1);
    expect(provenanceOffset).toBeGreaterThan(failFastOffset);
    expect(localVerificationOffset).toBeGreaterThan(provenanceOffset);
    expect(imageLoadOffset).toBeGreaterThan(localVerificationOffset);
    expect(runbook).toContain(
      "for artifact_file in \\\n  connectwise-legacy-rollback-image.tar.gz \\\n  connectwise-legacy-rollback-cloudflared-image.tar.gz \\\n  connectwise-legacy-rollback-image.sha256 \\\n  connectwise-legacy-rollback-image.json \\\n  connectwise-legacy-rollback-image.cdx.json \\\n  connectwise-legacy-rollback-cloudflared-image.cdx.json \\\n  connectwise-legacy-rollback-compose.yml\ndo",
    );
    expect(runbook.match(/^\s*docker compose \\$/gmu)).toHaveLength(7);
    expect(
      runbook.match(/^\s*--file "\$verified_compose" \\$/gmu),
    ).toHaveLength(7);
    expect(
      runbook.match(
        /^\s*--project-directory <REVIEWED_REPOSITORY_CHECKOUT>\/deploy\/http-gateway \\$/gmu,
      ),
    ).toHaveLength(7);
    const legacyHealthOffset = runbook.indexOf(
      "Confirm the legacy gateway and tunnel are access-restricted and healthy",
    );
    const recoveryRoutingOffset = runbook.indexOf(
      "Restore the captured legacy routing/client configuration only for the smallest approved recovery cohort",
    );
    expect(legacyHealthOffset).toBeGreaterThan(-1);
    expect(recoveryRoutingOffset).toBeGreaterThan(legacyHealthOffset);
    expect(runbook).toContain(
      "service, security, and ConnectWise owners explicitly approve retirement",
    );
    expect(runbook).toContain(
      "only under a separate reviewed change with verification that no client still depends on them",
    );
    expect(runbook).toContain(
      "does not authorize deployment, DNS, Cloudflare or Entra changes, secret access, ConnectWise access, or production cutover",
    );
  });
});
