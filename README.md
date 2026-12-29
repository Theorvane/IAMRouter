<div align="center">
  <h1>
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/brand/iamrouter-lockup-dark.svg" />
      <img src="assets/brand/iamrouter-lockup-light.svg" alt="IAMRouter" width="280" />
    </picture>
  </h1>

  <p><strong>Control who can call which LLM — and account for every attempt.</strong></p>

  <p><a href="https://github.com/Theorvane/IAMRouter/actions/workflows/check.yml"><img src="https://github.com/Theorvane/IAMRouter/actions/workflows/check.yml/badge.svg" alt="Repository checks" /></a> <a href="package.json"><img src="https://img.shields.io/badge/Node.js-%3E%3D22.14-339933" alt="Node.js 22.14 or later" /></a> <a href="docs/roadmap.md"><img src="https://img.shields.io/badge/status-in%20development-6366f1" alt="In development" /></a></p>

  <p><a href="docs/guides/evaluate.md">Evaluate locally</a> · <a href="docs/README.md">Documentation</a> · <a href="docs/openrouter-compatibility.md">Compatibility</a> · <a href="CONTRIBUTING.md">Contribute</a></p>
</div>

IAMRouter is an LLM access-control gateway for a single organization. It combines user and role policies, approved model/provider routes, usage accounting, and audit records behind compatible chat boundaries. Use an **OpenRouter-delegated route** or a **managed route** to registered OpenAI, Anthropic, and Google Gemini providers without treating routing as an authorization bypass.

> **In development:** the repository includes gateway modules, PostgreSQL adapters, service launchers, and management UI. Production acceptance still depends on deployment-owned identity, secrets, storage, ingress, and operational controls. See the [roadmap](docs/roadmap.md) and [acceptance scenarios](docs/acceptance.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/overview-dark.png" />
  <img src="assets/readme/overview.png" alt="IAMRouter overview with synthetic request totals, provider usage, free quota and approved routes" width="100%" />
</picture>

*Real repository UI, isolated synthetic demo data. No production connection or live provider call. [Screenshot provenance and verification](assets/readme/README.md).*

## A look inside

<table>
  <tr>
    <td width="50%"><a href="assets/themes/signin-theorvane-light.png"><img src="assets/themes/signin-theorvane-light.png" alt="Current signed-out screen with account and password fields, SSO tab and language buttons; no appearance controls" /></a><br /><strong>Sign in</strong> · Local accounts and optional OIDC/Keycloak SSO. Appearance follows saved browser preferences.</td>
    <td width="50%"><a href="assets/readme/models.png"><img src="assets/readme/models.png" alt="Models with activation toggles, declared modalities and discovery policy" /></a><br /><strong>Models</strong> · Discover, classify and activate approved models.</td>
  </tr>
  <tr>
    <td><a href="assets/readme/routing-priority.png"><img src="assets/readme/routing-priority.png" alt="Priority router with ranked models and fallback controls" /></a><br /><strong>Routing</strong> · Rank models and bound fallback. <a href="assets/readme/routing-jev.png">Jev selection</a> is also available.</td>
    <td><a href="assets/readme/playground.png"><img src="assets/readme/playground.png" alt="Playground conversation with a clearly synthetic local reply" /></a><br /><strong>Playground</strong> · Try a model or router; this reply is mocked.</td>
  </tr>
  <tr>
    <td><a href="assets/readme/iam-users.png"><img src="assets/readme/iam-users.png" alt="Synthetic human and service principals, policy attachments and groups" /></a><br /><strong>IAM</strong> · Users, service accounts, groups and policy attachments.</td>
    <td><a href="assets/readme/iam-policies.png"><img src="assets/readme/iam-policies.png" alt="Composable policy documents and built-in guardrail templates" /></a><br /><strong>Policies</strong> · Compose explicit Allow and Deny rules.</td>
  </tr>
</table>

[SSO screen](assets/readme/signin-sso.png) · [Groups](assets/readme/iam-groups.png) · [Roles](assets/readme/iam-roles.png) · [Discovery candidates](assets/readme/models-discovery.png)

The gallery shows implemented components with mock fixtures, not a production-readiness certification. SSO is a single operator-configured OIDC option; provider-specific social sign-in buttons are not implemented. The Jev image shows configuration, not a live decision-service result.

## Make it yours in Settings

After signing in, open **Settings** in either console. Choose one of seven palettes—**Theorvane** (default Magenta/Pink), **Catppuccin**, **Tokyo Night**, **Nord**, **GitHub**, **Gruvbox** or **Solarized**—and independently select **System**, **Light** or **Dark**. System follows the operating system color scheme. Preferences stay in this browser and do not change permissions or authentication. The signed-out screen uses saved appearance and offers no palette or mode controls.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/themes/builtin-settings-theorvane-dark.png" />
  <img src="assets/themes/builtin-settings-theorvane-light.png" alt="Built-in Settings showing all seven color palettes and independent System, Light and Dark modes" width="100%" />
</picture>

<table>
  <tr>
    <td width="50%"><a href="assets/themes/workspace-settings-catppuccin-dark.png"><img src="assets/themes/workspace-settings-catppuccin-dark.png" alt="Authenticated workspace Settings in Catppuccin Dark, with mode buttons and a Color palette selector" /></a><br /><strong>Catppuccin</strong> · The workspace uses the same browser preference model.</td>
    <td width="50%"><a href="assets/themes/workspace-playground-tokyo-night-dark.png"><img src="assets/themes/workspace-playground-tokyo-night-dark.png" alt="Non-admin member Playground in Tokyo Night Dark with an explicitly synthetic local conversation" /></a><br /><strong>Tokyo Night</strong> · The selected palette carries into the member Playground.</td>
  </tr>
</table>

[Settings and persistence guide](docs/guides/builtin-management.md#appearance-in-authenticated-settings) · [Both consoles, signed-out variants and capture evidence](assets/themes/README.md)

These theme captures use the actual UI after the Settings-only change in PR #1259 with synthetic loopback responses. The earlier overview and feature gallery remains a historical capture documented in its own provenance.

## Why IAMRouter?

- **Authorize the destination, not just the API key.** Evaluate both the model and final inference provider. Default Deny and explicit Deny precedence remain in effect across supported paths.
- **Keep routing inside policy.** Select only approved candidates; fallback stays within a route kind. Caller-supplied arbitrary upstream URLs are not a proxy feature.
- **Separate access from provider credentials.** Gateway identity and attachment controls are distinct from administrator-registered upstream secret references.
- **Make accounting limitations visible.** Preserve per-attempt usage and audit evidence; missing usage and possibly billed failures must not masquerade as zero cost. Estimated cost is not provider-billed cost.
- **Measure compatibility instead of assuming it.** Contract tests, pinned structural schema checks, and bounded external-client conformance record what has actually been verified.

## Architecture

![IAMRouter routes client requests through identity, policy and limits to approved OpenRouter or direct-provider destinations, with audit and usage records](assets/iamrouter-overview.svg)

### How a request flows

1. Authenticate the caller and resolve their current principal and attachments.
2. Resolve approved route candidates and evaluate the complete enforceable model/provider scope.
3. Check limits before invoking an allowed upstream.
4. Record attempt usage and the required audit outcome, including supported failure paths.

| Route | Upstream boundary | Authorization boundary |
| --- | --- | --- |
| **OpenRouter-delegated** | A registered OpenRouter upstream | Model and enforceable final-provider scope; constrained routing/fallback |
| **Managed** | Registered direct OpenAI, Anthropic, or Google Gemini adapter | Model and final provider; managed selection among allowed candidates |

The diagram is a conceptual overview, not a timing guarantee for every persistence operation. Read [routing](docs/routing.md) and [architecture](docs/architecture.md) for ordering and failure semantics.

## Capability map

“Implemented” here means repository modules and tests, **not** a deployable release or exhaustive provider certification.

| Area | Repository evidence | Boundary to keep in mind |
| --- | --- | --- |
| Identity and policy | Principal/role evaluation, attachment authentication, policy simulation | Internal IAM-style engine, not AWS IAM integration |
| Gateway and routing | Chat/model HTTP boundaries, Node socket bridge, managed/delegated coordination | Deployment-owned bootstrap; only registered, approved destinations |
| Providers and streams | OpenRouter, OpenAI, Anthropic, Gemini adapters; bounded text, tools, image, and streaming cases | Exact fields, combinations, and clients are bounded by the compatibility matrix |
| Persistence and accounting | PostgreSQL adapters and migrations, usage ledger, audit and export modules | Application-owned connection lifecycle, secrets, retention, and operational controls |
| External clients | Pinned OpenAI/OpenRouter SDK, AI SDK, and OpenCode conformance cases | Controlled fixtures are not live-provider or all-workflow certification |

Start with the [compatibility matrix](docs/openrouter-compatibility.md), [AI SDK evidence](docs/ai-sdk-conformance.md), and [OpenCode evidence](docs/opencode-conformance.md) before choosing a client workflow.

## Quick start

Requires **Node.js 22.14 or later**, npm, and **Python 3.11 or later** for document checks. This is a source checkout, not an npm package installation.

```sh
git clone https://github.com/Theorvane/IAMRouter.git
cd IAMRouter
npm ci
npm run check
```

`npm run check` runs TypeScript checks, linting, tests, document/contract checks, and offline validation of reviewed OpenRouter structural pins. It does **not** start a gateway or call live inference providers. Without an explicit test database URL, real PostgreSQL integration tests skip; unit and embedded database tests still run.

For a smaller first look, run the policy and routing contracts:

```sh
node --experimental-strip-types --test --test-reporter=spec \
  test/policy.contract.test.ts test/route.contract.test.ts
```

### Actual local verification

![Visualization of a real local policy and routing contract run; see the accompanying transcript and reproduction notes for exact results](assets/contract-checks.svg)

*Actual local contract-test output rendered as a terminal-style visualization, not a product UI or live-provider session. See [asset provenance and reproduction](assets/README.md) and the [raw transcript](assets/contract-checks.txt). A focused passing run is not a production-readiness claim.*

Continue with the [evaluation guide](docs/guides/evaluate.md) for PostgreSQL checks, schema drift, and deployment responsibilities. For the UI and service bootstrap, read the [built-in management guide](docs/guides/builtin-management.md) and [service guide](docs/guides/service.md). The documentation screenshot fixture is not a deployment recipe.

### Security and operations

Default Deny and explicit Deny precedence apply before approved upstream calls. Provider keys belong in operator-controlled secret custody; do not put credentials in the README, screenshots, logs, or source control. Quota, usage, audit durability, private TLS ingress, and database privileges require deliberate operator configuration. Review the [security invariants](AGENTS.md#security-invariants), [management authentication and sessions](docs/guides/builtin-management.md), and [service lifecycle](docs/guides/service.md) before running a service.

## Documentation

| I want to… | Start here |
| --- | --- |
| Understand the product and release gates | [Requirements](docs/PRD.md) · [Acceptance](docs/acceptance.md) · [Roadmap](docs/roadmap.md) |
| Evaluate the source checkout | [Local evaluation](docs/guides/evaluate.md) · [Engineering harness](docs/harness.md) |
| Integrate a compatible client | [OpenRouter compatibility and setup](docs/openrouter-compatibility.md) |
| Understand authorization and routing | [Routing contract](docs/routing.md) · [Architecture](docs/architecture.md) |
| Find detailed contracts and decisions | [Documentation index](docs/README.md) |
| Continue development as a contributor or agent | [Contributing](CONTRIBUTING.md) · [Agent handoff](docs/HANDOFF.md) · [Coding rules](docs/coding.md) |

## Contributing

Open an issue, write an English implementation plan, use an issue-numbered branch, and submit a pull request. Production-code changes follow red–green–refactor; documentation-only changes run applicable checks. Contributions require a human DCO sign-off and disclosure of material AI assistance. See [CONTRIBUTING.md](CONTRIBUTING.md).

Repository documentation is written in English. [CLAUDE.md](CLAUDE.md) links to [AGENTS.md](AGENTS.md). Planning interviews use the [grill-with-docs skill](skills/grill-with-docs/SKILL.md), with agreed terminology in [CONTEXT.md](CONTEXT.md); upstream skill licensing is preserved in [skills/LICENSE](skills/LICENSE).

### Service process adapter

For an explicit deployment-owned bootstrap, validated listener settings and bounded signal shutdown, see [running the gateway service](docs/guides/service.md). This is not a turnkey deployment or a built-in quota/secret-manager implementation.


### Codex device OAuth (operator authentication only)

See [Codex OAuth setup](docs/guides/codex-oauth.md) for isolated official-CLI login/status/logout. Subscription-backed model inference through the gateway is not implemented by this command.

## License

IAMRouter is licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for details.
