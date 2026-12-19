# Send real emails

Puppy emails people to confirm their address and to choose a new password.

**Until this is set up**, no email is sent. While you develop, the link is printed in the terminal running `npm run dev`, so you can still test it. On a live site, people would not receive their links, so set this up before you invite customers.

## Amazon SES

1. In the [SES console](https://console.aws.amazon.com/ses/), choose the Mumbai region (`ap-south-1`) and verify your domain.
2. Request production access. Until AWS approves it, SES only sends to addresses you have verified.
3. Open **SMTP settings** and create SMTP credentials. These are not your normal AWS keys.
4. On a live site, enter these on the **Setup** page in Puppy, under Email. While you develop, add them to `.env` and restart:

```
SMTP_HOST=email-smtp.ap-south-1.amazonaws.com
SMTP_PORT=465
SMTP_USER='your SMTP user name'
SMTP_PASS='your SMTP password'
MAIL_FROM='Puppy Ads AI <hello@your-domain.com>'
```

`MAIL_FROM` must use the domain you verified. Any other email service with SMTP works with the same five lines.

`APP_URL` must be your live address, because the links in the emails are built from it.

## If emails do not arrive

Look for a line starting with `[email]` in the server log. It says what the mail server answered. Also check the spam folder, and that your domain has the DKIM records SES gave you.
