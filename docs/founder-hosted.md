# Private hosted founder test

This test builds on the fictional workflow from #82 and the private founder fixture from #84 at `9614438`. It serves only `https://founder.pharmasoins.ca` from a separate Engineering-host process. The form supplies a fixed fictional name and callback number. State is held in memory and the origin stops at **December 3, 2026, 11:59 p.m. Toronto time**.

## Before opening access

1. Record Code Review and Assurance approval on the exact revision and verify its test and browser checks. On the Engineering host, install locked runtime dependencies using Node 22 and `npm ci --omit=dev`.
2. Create a self-hosted Access application covering every path on the exact hostname. Use one Allow policy for the sole founder-approved identity, require MFA for this app and use a short session such as one hour. Check effective policies for broader Allow, Bypass or Service Auth rules. Preserve existing applications and organization-wide policy. Hold rollout if the account cannot enforce MFA on the authorized plan.
3. Create a dedicated outbound-only Cloudflare Tunnel. Map the exact hostname to `http://127.0.0.1:27977`, preserve the incoming Host and enable **Protect with Access** using the app's team and audience. Use a 404 catch-all. Create the proxied DNS record after the reviews and Access policy are in place. Verify the origin port is unreachable from other machines and that there are no alternate routes or public preview URLs.
4. Use private credential channels for the dedicated Tunnel credential and the separate founder-controlled passphrase. Use a masked prompt or a secret store. Keep credentials out of process arguments, URLs, logs and the repository.

[Access token validation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) · [Application MFA](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/independent-mfa/) · [Tunnel settings](https://developers.cloudflare.com/tunnel/advanced/origin-parameters/)

## Start and verify

Set the following only for the launcher process. Read the issuer, audience and authorized identity from the verified Access application.

| Variable | Value |
| --- | --- |
| `PHARMASOINS_HOSTED_FOUNDER` | `1` |
| `PHARMASOINS_ACCESS_ISSUER` | Exact HTTPS team domain on `cloudflareaccess.com` |
| `PHARMASOINS_ACCESS_AUDIENCE` | Exact Access application audience |
| `PHARMASOINS_ACCESS_EMAIL` | Sole founder-approved identity |
| `PHARMASOINS_FOUNDER_PASSPHRASE` | Founder-controlled passphrase of at least 16 characters |

Run `node scripts/founder-hosted.mjs`. The listener binds to `127.0.0.1:27977`. Keep operational logs free of headers, queries and bodies. Verify that the approved hostname challenges signed-out visitors, another identity is denied, valid Access still requires the app passphrase, and direct or cross-origin requests fail. Verify that public and preview routes cannot use founder sign-in. Product can verify the signed-out behavior and guide the founder through the signed-in steps.

## Founder walkthrough

1. Open the approved hostname. Complete Access and MFA with the approved identity. At the separate app prompt, enter `founder` and your private passphrase.
2. Choose a reason, check the consent box and create the QR. The fictional name and number are already filled in. Copy the code from the end of the link after `?r=`.
3. Open `/tableau.html`, enter `514-111-1111` and choose **Ajouter une demande**. Paste the code, accept the terms and attach it. Open the request and save a status.
4. Open `/demandes.html` in the same browser and check the dated status. Close the session after testing.

## Teardown

Engineering owns teardown. At or before the deadline, stop the origin and dedicated Tunnel connector, revoke the app's Access sessions and allow policy, then remove only the dedicated DNS, Tunnel and Access resources. Clear dedicated credential entries. Verify that the hostname no longer reaches the origin and that the public homepage still loads. The deadline stops the process and clears its in-memory state. Startup after the deadline is refused.
