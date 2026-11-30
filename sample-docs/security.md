# Account and workspace security

Tandemly provides controls to help workspace owners protect their team’s projects and client information.

## Sign-in protections

Use a unique password and turn on multi-factor authentication (MFA) from **My profile → Security**. MFA uses an authenticator app; save its recovery codes somewhere private and accessible only to you. Studio workspaces can configure SAML single sign-on from **Workspace settings → Security**. Once SSO is enforced, members sign in through the organization’s identity provider.

Workspace owners can review active members under **Workspace settings → Members** and remove access when someone leaves the team. The audit log records administrative events such as membership and security-setting changes.

## Data protection

Connections to Tandemly use HTTPS with TLS 1.2 or later. Workspace data is encrypted at rest using AES-256. Production data is hosted in the United States and backed up daily; backups are retained for 35 days. These safeguards do not replace your own access controls, endpoint security, or backup requirements.

Client portal access is separate from internal workspace membership. Share client links only with the intended recipients, and review project permissions before inviting a guest.

## Suspected account compromise

If you think an account is compromised, reset its password from a trusted device, revoke unknown sessions in **My profile → Security**, and notify your workspace owner. Owners should remove unfamiliar members and review recent changes in the audit log.

Report a suspected security incident to **security@tandemly.example**. Include the workspace name, the affected account, and when you noticed the issue. Do not send passwords, MFA codes, recovery codes, or payment-card details.

Tandemly support will never ask you for a password or MFA code. Verify unexpected sign-in or integration requests with your workspace administrator before approving them.
