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

### Turn on ad creation (optional)

Connecting an account only lets Puppy read. Creating ads needs a second Meta sign-in with these permissions:

| Permission | Why Puppy asks |
|---|---|
| `ads_read` | Read campaigns and results, as before |
| `ads_management` | Create the campaign, ad set and ad |
| `pages_show_list` | List the Facebook Pages an ad can come from |
| `pages_read_engagement` | Use the chosen Page in an ad |
| `pages_manage_ads` | List the Page's lead forms |
| `business_management` | Reach ad accounts and Pages owned by a business |

1. Add these permissions to your app at developers.facebook.com. For customers, request each one in App Review. Until Meta approves them, only people with a role on the app can grant them.
2. Make sure you are the workspace owner and a Puppy admin. On a live site, `deploy/make-admin.sh` makes someone an admin. Other owners see the button only after an admin turns on **Ad creation for customers** in Setup. It is off at first: turn it on once Meta has approved the permissions.
3. Connect Meta as above. Then open **Ad networks** and choose **Turn on ad creation** on that connection. Sign in as the same Facebook person, and leave every permission ticked.
4. The connection now says **Ad creation on**. Open **Create ads** in the menu and choose **New ad**.

Every ad is created paused, after the owner approves it. To start one, turn on its campaign, ad set and ad in Ads Manager, or with **Manage** on the Create ads page. Performance settings hold two limits that are checked at approval: the monthly ceiling, and a daily limit for all ads created in Puppy (₹5,000 until the owner changes it).

The same permission lets the owner pause and restart campaigns, ad sets and ads on the **Ads** page. Puppy reads the current state from Meta first, and shows the budget before a restart. A restart that could pass the monthly ceiling shows a warning, but is not blocked.

**Edit** on the Ads page, and **Manage** on the Create ads page, change what is already at Meta:

- **Campaign and ad set:** name and budget, where the budget is. An ad set also has its last day, places (cities, states, countries and pincodes), ages, gender, interests and other details, education level, placements and devices.
- **Ad:** name, headline, main text, description, button, website address and picture. Meta cannot change these in place, so Puppy makes a new version of the ad. Meta reviews it again, and likes and comments on the old version may not carry over.
- **Only in Ads Manager:** videos, carousels, ads that show an existing post, and audiences that Advantage+ decides.

If you made a **Facebook Login for Business** configuration, put its ID in `META_PUBLISH_CONFIG_ID` and restart. The permissions then come from the configuration, so it must include all six. Choose the **User access token** type: a system user token belongs to a different login, and Puppy will refuse it.

On a live site set up before ad creation existed, copy the `/api/drafts/` block from `deploy/nginx.conf` into the installed nginx file and reload nginx. Without it, uploads over 1 MB are refused.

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

## ChatGPT Ads

ChatGPT Ads has no sign-in for other tools. The owner makes an API key at [ads.openai.com/settings](https://ads.openai.com/settings) and pastes it on **Ad networks**. One key covers one ad account.

A read-only key is enough to see numbers. To create, edit, pause and restart ads:

1. Make a key that can manage ads. If Puppy already has a read-only one, choose **Replace key**.
2. Choose **Turn on creating and editing** on the connection. This also turns on pause and restart. For pausing only, choose **Turn on pause and restart** instead. The same people see these as see ad creation for Meta.
3. Open **Create ads**, choose **New ad**, and tick ChatGPT Ads. Fill in the website address, places, title (50 letters), text (100 letters) and a picture of at least 640 × 640.
4. After you approve it, Puppy creates a campaign, an ad group and an ad, all paused. **Manage** on the Create ads page turns each one on or off, and edits it.

Good to know:

- **Budget:** OpenAI has a lowest daily budget for each currency. When yours is too low, Puppy shows the amount OpenAI asks for, and creates nothing.
- **Leads:** ChatGPT ads have no lead form, so the ad needs a web page with your form. Puppy adds `utm_campaign` with the campaign's name to the address, unless the address already has `utm_` tags. If your website saves that name in the CRM, leads match by themselves. OpenAI must be able to open the page.
- **Editing:** changing the title, text, address or picture starts a new review at OpenAI. A change someone else made at the same time is never overwritten.
- **Numbers:** a new ad appears on the **Ads** page the day after it first shows. Until then use **Manage**.

OpenAI does not tell Puppy what a key may do. If the key is read-only, the first change fails with a message saying so, and nothing changes. A campaign that OpenAI paused itself can only be restarted in ChatGPT Ads Manager.

## If something fails

| What you see | Likely reason |
|---|---|
| "redirect_uri" error on the network's page | The redirect address does not match exactly. `APP_URL` in `.env` must be the address you open in the browser. |
| "The developer token only has test access" | Apply for Basic access in the API Center. |
| No accounts listed | You signed in with a login that does not manage the ad accounts. |
| "Ad creation is still off" | A permission was unticked, or Meta has not approved it for your app yet. |
| "Reconnect needed" | Access ended or was removed. Choose Reconnect. Your stored numbers are kept. |

## Changing versions

Networks retire old API versions. Set `META_API_VERSION` or `GOOGLE_ADS_API_VERSION` in `.env` after testing. Google Ads v26 is scheduled to stop in November 2027.
