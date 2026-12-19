# Connect real ad accounts

On a live site, use the **Setup** page in Puppy instead of a file. See [GO-LIVE.md](GO-LIVE.md).

While you develop, put the keys in `.env` in the project root, then restart `npm run dev`. Never commit `.env`.

## Meta

1. Open your app at [developers.facebook.com](https://developers.facebook.com/apps). Copy the **App ID** and **App secret** from App settings > Basic into `META_APP_ID` and `META_APP_SECRET`.
2. Add the **Facebook Login** and **Marketing API** products if they are missing.
3. Under Facebook Login > Settings, add this redirect address for your live site:
   `https://YOUR-DOMAIN/api/oauth/meta/callback`
   While the app is in Development mode, Meta accepts `http://localhost` addresses without adding them.
4. Until Meta approves `ads_read` for your app in App Review, only people with a role on the app can connect. That is enough for your own accounts, but not for customers.

Meta access lasts about 60 days and cannot renew itself. Puppy shows a reminder in the last week.

If this is the same Meta app your LMS uses, do not remove or re-create its secret. The LMS depends on it.

## Google Ads

1. In [Google Cloud Console](https://console.cloud.google.com/apis/credentials), enable the **Google Ads API** for the project.
2. Open your OAuth client (type: Web application) and add these redirect addresses:
   - `http://localhost:5180/api/oauth/google/callback`
   - `https://YOUR-DOMAIN/api/oauth/google/callback`
3. Copy the client ID and secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
4. In your Google Ads **manager account**, open Admin > API Center. Copy the developer token into `GOOGLE_ADS_DEVELOPER_TOKEN`.
5. Check the access level on that page. **Test access only works with test accounts.** Real accounts need Basic access or higher.
6. While the OAuth consent screen is in **Testing**, add your Google login as a test user. Google ends access after 7 days in this mode, so you will need to reconnect weekly until you publish the app.

Google has a single ads permission that covers reading and editing, so its consent screen says "manage". Puppy contains only read requests.

## If something fails

| What you see | Likely reason |
|---|---|
| "redirect_uri" error on the network's page | The redirect address does not match exactly. `APP_URL` in `.env` must be the address you open in the browser. |
| "The developer token only has test access" | Apply for Basic access in the API Center. |
| No accounts listed | You signed in with a login that does not manage the ad accounts. |
| "Reconnect needed" | Access ended or was removed. Choose Reconnect. Your stored numbers are kept. |

## Changing versions

Networks retire old API versions. Set `META_API_VERSION` or `GOOGLE_ADS_API_VERSION` in `.env` after testing. Google Ads v26 is scheduled to stop in November 2027.
