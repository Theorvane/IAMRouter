# Support AWS and on-premises deployments

IAMRouter must be deployable on both AWS and on-premises infrastructure. Relying exclusively on one environment's managed services would simplify initial development but restrict where the company can operate the product. Authentication, secret storage, and audit retention therefore need clear interfaces with environment-specific implementations. The deployment order and whether both environments must pass release validation remain open decisions.
