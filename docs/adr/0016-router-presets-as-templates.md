# Keep built-in routers as templates over approved source bindings

For #1209 / THE-222, the owner chose a built-in router catalog with custom routers instead of a source-alias-first editor. Jev, Priority, Weighted and Latency are immutable templates; configuring one creates an ordinary independently named source-bound route, rather than implicitly registering globally executable model IDs. This preserves ADR 0015's dual-ID IAM and exact source authority at the cost of requiring an approved model group for each usable copy.

Deleting the last custom router selects an empty owned configuration through the same atomic Save boundary. An empty selection exposes no owned routes and does not reactivate suggested defaults; explicit legacy composition remains unchanged. Route names are optional display metadata while aliases remain the stable model IDs. Older strict readers must be upgraded before saving names or an empty selection.
