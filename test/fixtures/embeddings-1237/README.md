# Embedding UI receipts (#1237 / THE-245)

Actual Orca browser against the repository's real disposable `scripts/self-service-browser-fixture.ts`, with a private temporary copy that enables embeddings, applies the optional SQL and seeds one disabled synthetic OpenAI binding. Real management session/CSRF/IAM/database boundaries and both console shells were used; no real provider was contacted. The temporary fixture is not a production configuration.

- `builtin-desktop-models.png`: desktop English built-in shell after Models activation. Binding is On, local endpoint/model/dimensions visible; no route-setting control appears in the embedding section.
- `workspace-mobile-routing-ko.png`: React workspace Korean, 390 × 844, after the saved route is read back. No activation control is present on Routing; document/viewport width both 390 with no horizontal root overflow.
- `api-readback.json`: sanitized database-backed management readback after activation and Routing save. One active embedding binding, ordered candidate preserved, independent routing generation 1 and zero chat routers. No credentials or input/vector content.

Desktop activation and routing Save used trusted browser clicks. The mobile workspace read the same persisted state. Console diagnostics contained no JavaScript error (React's development-tools informational message only). Serialized DOM tests additionally exercise the same shared mount and write-domain boundaries. The local fixture's synthetic credential files and temporary script are not committed.
