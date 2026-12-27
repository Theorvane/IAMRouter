# IAMRouter

**Embedding binding**:
An administrator-activated association between a provider account and an embedding family.

**Embedding family**:
A set of explicitly compatible embedding models with the same vector meaning and dimensions. Equal dimensions alone do not establish compatibility.

**Provider credential envelope**:
An authenticated encrypted provider credential whose decryption authority is held separately from its stored representation.

**Reservation**:
A temporary allocation of request allowance and potential monetary exposure before model inference.

**Liability ceiling**:
An administrator-attested maximum monetary exposure for one bounded inference attempt.

**Uncertain hold**:
Reserved monetary exposure whose final charge or absence of charge has not been established.

**Settlement evidence**:
An authoritative attestation of the final monetary liability for a particular inference attempt.

Shared domain language for the product that controls access to company-provided LLM resources and records their use.

## Language

**Deny-only startup**:
A service start that exposes management while withholding all inference authority.

**Configuration revision**:
An immutable complete set of approved provider registrations and owned-route settings saved for review or publication.

**Configuration draft**:
An unsaved complete configuration prepared for a new immutable revision, including one copied from a saved revision for further review.

**Configuration publication**:
The explicit administrative selection of a saved configuration revision for future use; publication alone does not activate inference routing.

**IAMRouter**:
The product that evaluates access to approved LLM services through a unified API and records their use.
_Avoid_: OpenIAM

**Provider**:
An external company or internal platform that supplies model inference to the organization.

**Upstream**:
A service IAMRouter calls to fulfill a model request. Retired OpenRouter destinations may remain in historical records but are not executable upstreams.

**OpenRouter client compatibility**:
The ability of an external model client to use IAMRouter with OpenRouter request and response conventions while organizational access controls remain enforced, independently of hosted OpenRouter execution.

**Proxy gateway**:
The IAMRouter API boundary that authenticates a proxy token and routes an authorized model request to an approved upstream.

**Route**:
An administrator-approved path from an IAMRouter model alias to an upstream and upstream model.

**Route policy**:
The administrator-defined candidate restrictions, selection preference, and fallback boundary for a model alias.

**Inference provider**:
The service that actually runs a model request. Historically, a delegated route used OpenRouter as the upstream and a separate inference provider could serve the request.

**Delegated route**:
A stored legacy route that previously delegated final-provider selection to OpenRouter. It remains readable but cannot execute.

**Managed route**:
A route for which IAMRouter selects a registered direct provider and model before making the upstream call.

**Route decision service**:
An optional service that recommends one candidate from already eligible destinations. IAMRouter remains responsible for selection and the inference call.

**Jev-assisted selection**:
A routing strategy that asks Jev to recommend one eligible destination.

**Owned route**:
A route for which IAMRouter selects and retries executable registered destinations. Retired members may remain stored without becoming eligible.

**Routing strategy**:
A recommendation rule over the eligible destinations of an owned route.

**Reservation**:
An admission commitment that holds sufficient quota or budget for the bounded attempts of a request until their usage is reconciled.

**Model alias**:
A model name exposed by IAMRouter that resolves to one or more approved routes.

**Named route**:
An independently configured route whose stable, unique model alias identifies its selection and fallback settings.

**Source alias**:
An existing approved model alias whose destination scope and access requirements also constrain a named route.

**Human user**:
An employee who signs in through company SSO to use models or the management interface.

**Service account**:
An identity used by an internal application to call models without a human session.

**Principal**:
A human user or service account whose permissions are evaluated.

**Proxy token**:
An IAMRouter-issued credential that a principal presents when calling the LLM proxy.

**Provider credential**:
A credential issued by an LLM provider to the organization for accessing its service.
_Avoid_: Proxy token

**Upstream credential**:
A server-held credential used by IAMRouter to call an upstream, including an OpenRouter API key or a direct provider key.

**Group**:
A permanent named collection of principals that shares attached policies without nesting groups inside groups.

**Role**:
A named set of temporary assumable permissions governed by a trust policy and maximum session duration. Legacy role memberships are migrated to groups while preserving backward-compatible evaluation.

**Policy**:
A composable, versioned JSON document containing statements (`Effect`, `Action`, `Resource`, and optional `Condition`) that allow or deny actions on IAMRouter resources.

**Managed policy**:
A built-in read-only policy shipped by IAMRouter (such as `AdministratorAccess`, `SelfService`, and `ReadOnlyAudit`) that can be attached to users, groups, or roles.

**Custom policy**:
An administrator-authored reusable JSON policy with immutable version history and an active default version.

**Inline policy**:
A JSON policy embedded directly on a single user, group, or role rather than shared across principals.

**Policy attachment**:
A link from a policy to a principal, group, or role. A principal can receive policies directly, inline, through groups, or while assuming a role.

**Audit event**:
A record of an access decision or administrative change that explains what happened later.

**Evidence correlation**:
A protected link between an access decision and the authenticated evidence accepted for that decision. It identifies the evidence without establishing the external truth or authority of its assertions.

**Content audit**:
Optional retention of LLM prompts and responses linked to audit events.

**Usage ledger**:
Per-attempt records of token usage and cost attribution, linked to the client request they served.

**SSO identity binding**:
An administrator-approved association between a company SSO issuer and subject identity and an IAMRouter principal.

**SSO management access token**:
A company SSO token intended to identify a human caller of the IAMRouter management API before policy evaluation.
_Avoid_: Proxy API token


**Runtime approval**:
Administrator-approved, versioned evidence binding a registered inference destination to its permitted request capabilities, enforcement bounds and validity period.

**Request binding**:
An immutable association between one authenticated model request, its approved routing scope and the exact bounded input it can execute.

**Active execution completion**:
Confirmation that an admitted model request finished successfully under its active execution authority with its required usage and audit retained.

**Reservation cleanup**:
Closing execution authority without asserting a successful model result or erasing unresolved monetary liability.

## Bounded Gemini root anchor metadata (#618)

Explicit strict:false Gemini schemas may carry root $anchor using the existing 1..64-character ASCII anchor grammar. Root anchors coexist with optional root $id and typed/nullable/union/local-reference roots; duplicate root/definition names reject before credentials. Named root references remain invalid recursive schemas; existing local root-$defs resolution is unchanged, with no fetching or nested-base changes. Immutable both-base HTTP, actual OpenAI SDK sockets and native captured streams retain the metadata. Nested non-definition anchors, malformed/dangling/cyclic refs, unused invalid definitions and strict/tool/Anthropic exclusions remain pre-secret failures. Depth16/shared20,000 visits/128 definitions and IAM/limits/accounting/persistence/privacy bounds remain. This supersedes earlier root-anchor exclusions only, not generated-output validation, equivalence or live/operational certification. Full #116 and unresolved #7 remain open. See [plan](docs/plans/618-gemini-root-anchor.md).

**Protected source snapshot**:
An immutable record of imported source observations and protected-value references, retained separately from destination approval and runtime authority.

**Built-in management account**:
An operator-enrolled sign-in identity bound to an existing human principal, without granting that principal additional permissions.

**Management session**:
A bounded sign-in continuity relationship that identifies a human principal while current permissions remain subject to evaluation.

**Monetary exposure**:
The sum of a principal's unresolved reservation liability across all windows and authoritative settled debits in the current quota window, in one policy currency.

**Reservation readback**:
A timestamped observation of a principal's reservation policy, admitted request count and monetary exposure, without a promise of future admission.

**Built-in router preset**:
A predefined routing template that administrators can inspect and use to create a custom router without granting destination authority.

**Custom router**:
An independently named routing configuration with a stable client model ID, an approved model group and an editable selection and fallback policy.

**Registered Model**:
A self-service model name bound to an administrator-controlled provider account, an upstream model and explicit execution bounds.

**Router Model**:
A callable model name that selects among registered models according to an administrator's routing strategy and fallback stages.

**Unverified Liability**:
A reserved upper bound for an inference attempt whose actual provider billing has not been independently confirmed.

**Provider-declared capability**:
A provider's explicit description of a model's input or output modality, distinct from local execution support and execution authority.

**Model activation**:
The saved operator choice that enables or disables a registered model, without granting invocation authority or router membership.

**Model routing eligibility**:
Whether an activated model is compatible with a locally implemented endpoint, subject to separate account, policy and runtime admission checks.

**Discovery candidate**:
A model identifier observed in a provider catalogue, distinct from a saved account binding, activation or router membership.

**Discovery policy**:
The operator's candidate-selection preference for future discovery on an account, separate from entitlement and activation.
