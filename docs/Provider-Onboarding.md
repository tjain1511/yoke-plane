# Dashboard-driven provider onboarding

**Product requirement.** An authorized administrator can connect and configure any supported provider from Settings → Compute providers. New accounts, credentials, images, regions and defaults require no source edit, environment-file change or application restart. Each provider needs an adapter once. Provider-side permissions, network prerequisites and image preparation still apply.

## Onboarding flow

1. Select the organization, project and provider. Show only fields declared by that adapter. Label required fields and explain where to obtain each value.
2. Authorize through a supported flow or enter a secret once. Send it to the backend for secure storage. Return only an opaque reference and masked status. Never persist raw secrets in the browser, logs, exports, source control or VM images.
3. Validate the account without provisioning. Show identity, permissions, regions and constraints. List available images or snapshots if the API supports discovery. Otherwise allow an explicit identifier and validate it. Resolve mutable names to a stable version where possible. Record the resolved identifier and scope.
4. Select one boot source, size, network profile, timeouts and access requirements. Display the effective configuration, inheritance, missing capabilities and estimated charges. Never silently downgrade isolation or network restrictions.
5. Offer a separately confirmed, potentially billable test launch. Verify boot, authenticated access, container support, pause, resume and deletion. Verify cleanup even after a timeout. Save the tested profile version and restrict who can use it.
6. Allow admins to rotate credentials, disable profiles, inspect dependent sessions and revert configuration. Revoke access immediately when policy requires it. Profile changes apply to new VMs unless explicitly approved for existing sessions.

## Adapter-specific setup to validate

| Provider | Dashboard fields | May require external setup |
| --- | --- | --- |
| Daytona | API key reference, organization, project, region, image or snapshot name/ID, resources | Create a project, grant access and prepare a trusted image or clean snapshot. Verify the target API version. |
| AWS EC2 | Account and role reference, region, subnet, security groups, instance type, AMI or versioned launch template, optional instance profile | Set up IAM trust and restricted permissions, network routes, quotas and AMI access. Prefer short-lived role credentials. An EBS snapshot alone is not a bootable AMI. |
| Railway | Project token reference, project, environment, boot source, resources and network mode | Create a project and environment and prepare an accessible image, template or clean checkpoint. Validate the selected source against the provider API. |

These are proposed UI fields. Provider support and plan restrictions must be verified before enabling a profile. Enforce the same validation for web, API and webhooks. Keep provisioning credentials separate from personal harness accounts and session-scoped AWS or Vault grants.

## Acceptance check · Configure without redeploying

For each provider, create profiles A and B with different boot markers from the dashboard. Verify the launched VM reports the selected marker. Reject an invalid identifier, a revoked credential and a cross-tenant profile. Rotate a secret and verify a new VM uses the updated reference. Confirm the old credential is unusable and the audit log contains no secret. Delete test resources and inspect the provider inventory for leftovers. Record any external prerequisites and manual steps.

Clean boot templates must never include previous user state. After VM expiry, provision clean compute and restore messages only. Do not restore user checkpoints from an expired VM.

## Provider references

- [Daytona images](https://www.daytona.com/docs/images) and [snapshots](https://www.daytona.com/docs/snapshots)
- [EC2 RunInstances](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_RunInstances.html)
- [Railway Sandboxes](https://docs.railway.com/sandboxes)
