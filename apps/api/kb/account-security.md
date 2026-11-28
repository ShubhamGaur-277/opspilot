# Account access and two-factor authentication (2FA)

## Lost 2FA device

If a customer lost the phone with their authenticator app, they should first try a backup code saved at setup. If they have no backup codes, support can start a 2FA reset:

1. Verify identity: the request must come from the account's email address and the customer must answer the security check sent by email.
2. A 2FA reset has a mandatory 24-hour security hold, then 2FA is disabled and the customer is asked to enrol a new device.
3. Never disable 2FA based on a phone call or a request from a different email address.

## Password reset

Customers can reset their password from the login page using "Forgot password". Reset links expire after 1 hour.

## Single sign-on (SSO)

SAML SSO (Okta, Azure AD, Google Workspace) is available on the Enterprise plan. Setup requires the customer's IdP metadata URL and takes about one business day with the account team. SCIM provisioning is available for automatic user onboarding.
