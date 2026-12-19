# Worker V2 staging and cutover acceptance checklist

> **Status:** required human-operated staging evidence before any production cutover. This checklist does not authorize deployment, DNS changes, secret entry, or ConnectWise access by itself. Perform those actions only with the approved Cloudflare, Microsoft Entra, and ConnectWise operators.

## Rules for evidence

- Record dates, operator identity, environment, pass/fail result, and a link or identifier for retained evidence.
- Never paste access tokens, refresh tokens, OAuth state, authorization codes, cookies, headers, client secrets, ConnectWise API keys, profile-secret JSON, ticket IDs, URLs containing IDs, raw request/response bodies, or log exports into this file, Git, PRs, or issue comments.
- Use approved secure records for secret values and any sensitive screenshots. This repository should retain only sanitized result references.
- A failed required gate blocks promotion. Do not work around a failed authorization or isolation check by broadening roles, ConnectWise permissions, or tool output.

## 1. Change and environment control

- [ ] Record the immutable release commit and confirm CI passed `npm run check` on that exact commit. Use a dedicated checkout with no concurrent writers, confirm `origin` is the canonical GitHub repository, and supply that full lowercase SHA as `STAGING_RELEASE_SHA`. Run `npm run prepare:staging` in a process that cannot access Cloudflare credentials or authenticated Wrangler state; record its bundle, configuration, deployment-runtime, deployment-launcher, and deployment-entrypoint SHA-256 digests in the approved operations record. Still credentialless, review and copy `scripts/bootstrap-verified-deployment.sh` to an independently controlled absolute path outside the checkout; retain that owner-executable, non-writable copy as the operator trust anchor. Only after that copy and all five digests are retained may approved authentication be made available to a separate invocation of the external bootstrap. Confirm the repository launcher remains non-executable and is treated only as authenticated input bytes; the bootstrap receives `DEPLOY_NODE_SHA256`, `STAGING_LAUNCHER_SHA256` as well as `STAGING_BUNDLE_SHA256`, `STAGING_CONFIG_SHA256`, `STAGING_DEPLOY_RUNTIME_SHA256`, and `STAGING_INTEGRITY_SHA256`; rejects inherited shell startup, Node injection/debug, dynamic-loader, Cloudflare/Wrangler endpoint, account, authentication-client, process-environment, development-variable, logging, proxy, and TLS/CA override variables before approved Node or repository code can observe credentials; removes inherited exported shell functions before the authenticated launcher starts; requires an operator-approved absolute regular, non-symlink Node executable in `DEPLOY_NODE_PATH` whose file and parent directory are non-writable, re-authenticates it against the retained `DEPLOY_NODE_SHA256` immediately before execution; authenticates the launcher through one descriptor and executes those exact bytes rather than reopening its path; and rejects modified, symlinked, or hard-linked launchers without exposing a credential canary. Confirm the authenticated launcher likewise executes the retained-digest deployment-entrypoint bytes without reopening its repository path, rejects invocation outside the physical reviewed root, and performs no Git or npm subprocess, dependency installation, lifecycle scripts, tests, or builds. Confirm the repository release guard freshly fetches `main` and accepts the exact `HEAD` only when it is contained in that fetched review boundary and the worktree is clean. Confirm the staging release manifest binds the generated regular, non-symlink, single-link `dist/index.js` bytes, reviewed `wrangler.jsonc` bytes, and complete installed deployment-runtime tree to that same release SHA. Confirm the repository integrity wrapper rejects any altered Wrangler shim or installed runtime file and independently rejects unsafe non-Node deployment environment overrides before invoking Wrangler, then passes only private read-only copies of the verified bundle and configuration bytes to Wrangler. Record the deployed Worker version ID and independently confirm the version tag exactly equals the approved full `STAGING_RELEASE_SHA`; a missing or mismatched tag blocks acceptance.
- [ ] Before deployment, download `v2-staging-release-<release-commit>` from the successful canonical `main` `v2-ci` run for the approved commit and follow the [retained V2 release-evidence verification procedure](cloudflare-workers-staging-howto.md#verify-retained-v2-release-evidence). Require GitHub attestation verification for all six retained files and `npm run verify:v2-evidence -- <downloaded-directory> staging <release-commit>` to pass. After `npm run prepare:staging`, require the same credentialless verifier to pass again with `--candidate-manifest dist/staging-bundle-manifest.json`, proving that the prepared bundle, reviewed configuration, and lockfile match the canonical CI release evidence. Missing, expired, substituted, unverifiable, or candidate-mismatched evidence blocks staging acceptance.
- [ ] Identify the staging Cloudflare account, Worker name, canonical HTTPS MCP URL, and separate production target. Do not reuse production KV or secrets in staging.
- [ ] Confirm the Worker is on a paid plan or an explicitly approved Workers plan with limits adequate for OAuth provider KV use, logging, and expected traffic.
- [ ] Confirm the existing `OAUTH_KV` runtime and preview namespace IDs bound in the reviewed `env.staging` configuration belong to approved, distinct, staging-only namespaces. Do not create or replace either namespace merely because this checklist is being followed, and do not substitute the production placeholders in `wrangler.jsonc`.
- [ ] Confirm staging DNS/TLS ownership and rollback owner. Do not change production DNS in this phase.
- [ ] Complete the required change-record fields in the [cutover and rollback runbook](cutover-rollback-runbook.md): legacy Docker/FastAPI rollback endpoint, responsible operator, numeric trigger thresholds, decision time, RTO, approved cutback order, health probes, and sanitized rehearsal evidence. It remains a restricted rollback path, not a V2 compatibility target.

## 2. Non-secret Worker configuration

- [ ] Set `MCP_CANONICAL_URL` to the literal staging MCP URL, including the `/mcp` path, and verify no redirect changes its raw URL.
- [ ] Set the staging Entra tenant ID and client ID.
- [ ] Set non-empty `ALLOWED_GROUP_IDS` and/or `ALLOWED_APP_ROLES` according to the approved eligibility policy. Confirm assignments are least privilege.
- [ ] Set `ALLOWED_CLIENT_REDIRECT_URIS` to the exact approved client callback URIs. Include loopback callbacks only when their path is explicitly approved.
- [ ] Set `CONNECTWISE_ALLOWED_ORIGINS` to exact canonical HTTPS origins only. Confirm every allowed origin is approved, has no path/query/fragment/credentials, and matches the origin of a mapped profile API base URL literally.
- [ ] Confirm no client, ordinary request header, MCP argument, or browser query parameter can select a ConnectWise profile, host, endpoint, or credential.

## 3. Secret and identity-mapping control

- [ ] Before Cloudflare authentication is available, review and copy `scripts/bootstrap-verified-secret-entry.sh` to an independently controlled absolute path; retain the lowercase SHA-256 values of the reviewed Node executable and the non-executable `scripts/put-staging-secret.sh` launcher. Establish the credential-bearing process from a clean parent with no loader or other injection overrides—the bootstrap's internal environment checks are only defense in depth because a loader can run before the first script line. Enter secrets only through that retained bootstrap with `DEPLOY_NODE_SHA256`, `STAGING_SECRET_LAUNCHER_SHA256`, and the release-evidence digests set, from the physical reviewed checkout with no concurrent writers. Confirm it authenticates the non-writable Node executable immediately before execution and executes the launcher bytes through one descriptor before repository code can observe authenticated state. Do not invoke the repository launcher directly or put secrets in `wrangler.jsonc`, `.dev.vars`, shell history, CI logs, screenshots, or evidence records.
- [ ] Provision a unique high-entropy `OAUTH_STATE_SECRET` of at least 32 random bytes.
- [ ] Provision the Entra client secret and confirm it is valid for the staging application without recording its value.
- [ ] Create `IDENTITY_PROFILE_MAP` using immutable Entra `<tid>:<oid>` keys only. Verify exactly the approved six test identities map to approved aliases; do not use names or emails as keys.
- [ ] Provision exactly one `CW_PROFILE_<ALIAS>` secret for each mapped alias. Verify each profile uses a dedicated ConnectWise API member/security role whose read/write permissions match that user's approved duties.
- [ ] Have an independent operator inspect binding names/counts and mapping coverage without exposing secret values. Confirm no unmapped identity can resolve a profile.

## 4. Entra/OAuth protocol acceptance

Perform these tests using approved staging identities and test clients; retain only sanitized evidence. `npm run test:live-staging` is a narrow read-path probe: interactive mode covers one OAuth login and verifies the token response grants exactly `mcp:read`, while `SMOKE_ACCESS_TOKEN` mode skips OAuth login and token acquisition and cannot independently verify the supplied token's granted scopes. Supplied-token output therefore reports the scope gate as untested; do not treat a successful read-path probe as scope evidence. The probe requires the direct allowlisted `get_my_member` projection with the expected mapped member ID, bounded direct allowlisted board-status rows, and bounded schedule rows for that member whose start times stay within the approved window and remain in chronological instant order (including across UTC offsets); wrappers, extra fields, malformed records, and oversized results fail closed. A pass in either mode does not complete this section or any other checklist gate. The smoke target must be a canonical HTTPS origin. When overriding `SMOKE_BASE_URL`, independently set `SMOKE_EXPECT_RESOURCE` to that approved origin plus `/mcp`; the script validates both before sending a supplied bearer token. Set `SMOKE_EXPECT_PROFILE_ALIAS` to the mapped alias expected for the approved identity, `SMOKE_TICKET_ID` to an approved non-sensitive test ticket, `SMOKE_EXPECT_MEMBER_ID` to that identity's approved mapped ConnectWise member, and `SMOKE_BOARD_ID` to an approved service board. The alias and member ID are compared locally; neither is sent as a caller-selected profile. Set both `SMOKE_SCHEDULE_START_DATE` and `SMOKE_SCHEDULE_END_DATE` to an approved `YYYY-MM-DD` window of at most seven days, known to contain non-sensitive test schedule data. The script has no implicit live ticket, member, board, or date-window target.

- [ ] Start login from the literal canonical MCP resource URL. Confirm Entra authorization uses S256 PKCE and OIDC nonce.
- [ ] Complete login for each of the six mapped identities. Confirm only each identity's own server-selected profile alias is returned by `whoami`.
- [ ] Attempt login as an unmapped but otherwise authenticated tenant identity. Confirm fail-closed denial with no profile-secret lookup.
- [ ] Attempt login without the approved group/app role. Confirm fail-closed denial with no profile-secret lookup.
- [ ] Test an ID token/audience/issuer/tenant failure in an approved non-production test path. Confirm a sanitized denial, not a callback crash or fallback.
- [ ] Test an unapproved dynamic-client redirect URI and a resource value differing from the canonical URL. Confirm registration/authorization is rejected.
- [ ] Complete an MCP refresh grant, then re-run eligibility after removing a staging role/group assignment. Confirm refresh is denied after eligibility revocation and no new profile client is created.
- [ ] Confirm authorization state, authorization code, and refresh-token behavior are one-time/rotating as implemented by the provider. Do not record token values.

## 5. MCP and ConnectWise acceptance

- [ ] Use MCP Inspector or another approved MCP client against staging; verify protocol discovery and OAuth interaction succeed over the canonical HTTPS URL.
- [ ] With each mapped test identity, call `whoami` and verify it returns only the expected profile alias.
- [ ] With each mapped test identity, call `get_service_ticket` only against an approved test ticket. Verify the response contains only numeric `id` and bounded `status`; it must not contain summary/description text, notes, attachments, metadata, URLs, credentials, or arbitrary upstream fields.
- [ ] Verify the catalog exactly matches [`legacy-read-surface-classification.md`](legacy-read-surface-classification.md): 42 registered tools, 41 model-visible, and `upload_connectwise_image` app-only. Confirm there is no generic API/path/method/body tool, debug/permission probe, memory/filesystem tool, URL-based upload, unbounded document transfer, or caller-selected profile/host.
- [ ] With each mapped test identity, call `get_company_details` only for an approved test company. Verify the exact numeric company ID and the five-field upstream selection, allowlisted projection, and sanitized audit/failure behavior; confirm callers cannot select a host, endpoint, conditions, profile, or credentials.
- [ ] With each mapped test identity, call `get_contact_details` only for an approved test contact. Verify the exact numeric contact ID, fixed minimized contact-field selection, allowlisted projection, and sanitized audit/failure behavior; confirm callers cannot select a host, endpoint, conditions, profile, or credentials.
- [ ] Exercise each bounded ticket and agreement read against approved staging records. Confirm caps, projections, note visibility filters, attachment-metadata-only behavior, and commercial fields match the documented schemas.
- [ ] Use the exact-release CI transport evidence to confirm every write-capable tool is denied without both `mcp:read` and `mcp:write`, before any profile-secret lookup or ConnectWise client creation. In the interactive staging smoke, confirm the OAuth token response grants exactly `mcp:read`. Do not invoke any write-capable tool against live staging before the separately approved write-enable gate, even with an apparently non-mutating argument shape.
- [ ] Treat write enablement as a separate blocked gate. Before any live write test, add and review an explicit `mcp:write` issuance/eligibility policy, obtain change-window approval, and define operation-specific acceptance and cleanup evidence. The current release must not issue `mcp:write`. In that approved window, verify service-ticket and schedule updates accept ConnectWise's field-native PATCH values (reference objects, strings, timestamps, and booleans), alter only the requested fields, preserve unrelated/custom fields, and reconcile ambiguous responses without a second write; retain sanitized request-shape and before/after evidence.
- [ ] Attempt malformed, zero, negative, non-integer, and excessively large tool arguments. Confirm schema rejection or sanitized failure; do not add a generic endpoint, condition, or raw request tool to diagnose errors.
- [ ] Send hostile profile/credential headers and MCP arguments while calling `get_service_ticket`. Confirm they cannot select another profile or alter the upstream host/client.
- [ ] Run simultaneous calls from at least two mapped identities to distinct approved test tickets. Confirm each invocation uses only its own ConnectWise API member and cannot observe the other user's profile-specific data.
- [ ] Use a ConnectWise API member that lacks a tested read permission. Confirm ConnectWise remains the final business-authorization boundary and the Worker returns a sanitized permission denial without broadening the role.

## 6. Audit and operations acceptance

- [ ] Restrict Cloudflare log access/export to approved operators. Record the approved retention period and review cadence in the secure operations record.
- [ ] Verify exactly one allowlisted audit event for every exercised tool invocation, plus sanitized `denied` events for MCP scope/profile and ConnectWise permission-denial cases.
- [ ] Inspect exported staging audit events. Confirm they contain no tool arguments, ticket IDs, ticket text/status values, tokens, headers, cookies, OAuth state, secrets, profile JSON, ConnectWise URLs, raw upstream bodies, or exception text.
- [ ] Configure alerts for sustained increases in `failure` or `denied` outcomes and for unexpected absence of audit events during known staging traffic. Alert payloads must remain limited to the audit allowlist.
- [ ] Record an incident contact, escalation path, and a tested procedure to disable access by removing a mapping/role and rotating the affected ConnectWise credential.

## 7. Promotion decision

All items below must be explicitly approved before production DNS/client cutover:

- [ ] All required sections above passed with sanitized evidence references.
- [ ] Security owner approved Entra eligibility, mapping, secret-management, audit retention/access, and alert configuration.
- [ ] ConnectWise owner approved each dedicated API member's least-privilege role and confirmed per-user data isolation testing.
- [ ] Service owner approved client redirect URIs, canonical URL, DNS/TLS plan, the completed [cutover and rollback runbook](cutover-rollback-runbook.md), support coverage, and monitoring window.
- [ ] A change window and rollback decision authority are recorded.
- [ ] Production deployment and DNS/client updates are separately approved and executed by authorized operators. This repository checklist is not a deployment command.

## Completion record

Use an approved secure system—not this repository—to record:

- environment and canonical URL;
- release commit and CI run;
- operators/approvers and timestamps;
- sanitized evidence references for each required gate;
- decision: `staging accepted`, `promotion approved`, `rolled back`, or `blocked`;
- any remediation work and its follow-up release commit.
