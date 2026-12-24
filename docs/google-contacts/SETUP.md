# Google Contacts sync — setup (owner 2026-12-14)

The LMS saves the phone numbers of each registered school's head teacher and teachers into ONE Google account's
contacts (`theoneste.n@rwandaolympiadfoundation.org`), named `<School> HT <Full name>` / `<School> T <Full name>`.
PR 1 connects the account and runs a **dry run** (reads only; nothing is written to Google).

## 1. Google Cloud (once, in the ROF Workspace)

1. Google Cloud console → the ROF project (or a new one) → **APIs & Services → Library** → enable **Google People API**.
2. **OAuth consent screen** → User type **Internal** (only rwandaolympiadfoundation.org accounts; no Google review,
   the authorisation does not expire). App name "ROF LMS". Scopes: `openid`, `email`, `.../auth/contacts`.
3. **Credentials → Create credentials → OAuth client ID** → **Web application**:
   - Authorised redirect URI: `https://<backend>/api/v1/google-contacts/oauth/callback`
     (production: `https://rofbackendtest.onrender.com/api/v1/google-contacts/oauth/callback`).
   - Copy the client ID and the client secret.

## 2. Server environment (Render, backend service) — never in GitHub or the website

| Variable | Value |
|---|---|
| `GOOGLE_CONTACTS_ENABLED` | `true` (leave unset to keep the feature off) |
| `GOOGLE_CONTACTS_CLIENT_ID` | the OAuth client ID |
| `GOOGLE_CONTACTS_CLIENT_SECRET` | the OAuth client secret |
| `GOOGLE_CONTACTS_REDIRECT_URI` | the redirect URI above, exactly |
| `GOOGLE_CONTACTS_ACCOUNT` | `theoneste.n@rwandaolympiadfoundation.org` (any other account is refused) |
| `GOOGLE_CONTACTS_TOKEN_KEY` | 32 random bytes, base64: `openssl rand -base64 32` (encrypts the stored authorisation) |

Changing `GOOGLE_CONTACTS_TOKEN_KEY` later makes the stored authorisation unreadable: connect again.

## 3. In the LMS (Super Administrator)

Menu → **Google Contacts** → **Connect Google account** → sign in as the account above and allow "contacts" →
back in the LMS: connected. **Run a dry run** → the report and every proposed change (also as CSV).

**Disconnect** revokes the authorisation at Google and deletes it from the LMS. The account owner can also remove it at
<https://myaccount.google.com/permissions>.

## 4. Saving the contacts (PR 2)

On the latest dry run: **Create** and **Rename** are saved unless you choose **Skip**; each **Review** waits for your
choice — **Create a new contact**, **Rename your contact** (when one of your contacts has the number) or **Skip**. A skip
is remembered (Google Contacts → **Not saved**, where it can be removed). **Apply** reads your contacts again first: a
contact changed in Google since the dry run is left as it is (run a new dry run). Nothing is ever deleted by an apply.

**Undo** (per apply): renamed contacts get their old name back; contacts the LMS created are deleted — only those nobody
changed in Google since. **Automatic saving** (switch, after a first apply): every 10 minutes when a registration
changed, and once a day, it creates contacts for new numbers and keeps the contacts the LMS saved named after the
registration; everything else waits for you. Before the first apply, export your contacts at contacts.google.com
(Export → Google CSV) as a backup.
