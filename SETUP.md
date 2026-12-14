# Setup Guide — Sanford Homeschoolers Check-In / Check-Out

This guide assumes no coding experience. If you can install an app and double-click a file, you can get this running.

For a more technical reference (how the roster grid works, CSV export format, etc.), see [README.md](README.md).

## What you'll need

- A computer that can stay on and connected to wifi while sessions are happening (a laptop, a mini PC, or even the check-in kiosk laptop itself).
- A USB or Bluetooth barcode scanner for each kiosk station (check-in and check-out). Any standard one works — no special setup, it just "types" the barcode like a keyboard.
- 10–15 minutes for the one-time setup below.

---

## Step 1 — Install Node.js

This system runs on **Node.js**, a free program. Go to **[nodejs.org](https://nodejs.org)**, download the **LTS** installer for your computer (Windows or Mac), and run it like any other installer. You don't need to configure anything during install — just click through it.

## Step 2 — Get the code

Go to the project's GitHub page and download it as a zip file:

1. Open **https://github.com/whiteoakowl/Sanford-Homeschoolers**
2. Click the green **Code** button → **Download ZIP**
3. Unzip it somewhere you'll remember, like your Desktop or Documents folder

*(If you're comfortable with git, `git clone https://github.com/whiteoakowl/Sanford-Homeschoolers.git` works too.)*

## Step 3 — Start it

Open the unzipped folder and double-click the file for your computer:

- **Windows:** `start-windows.bat`
- **Mac:** `start-mac.command`

A black window will pop up and do some one-time setup (this can take a minute the very first time), then your browser will open automatically to the home page.

> **Keep that window open** while you're using the system — closing it stops the server. You can minimize it.

**First time on a Mac?** macOS may say the file is from an unidentified developer. Right-click `start-mac.command`, choose **Open**, then click **Open** again in the popup. You only need to do this once.

**Prefer using a terminal?** That works too:

```bash
npm install
cp .env.example .env
npm start
```

## Step 4 — Log in and set a real password

Go to `/admin`, or click the small **Staff Login** link on the home page. Log in with:

- Username: `admin`
- Password: `changeme123`

Then open **Settings** and change the password to something only you know. This matters most if this computer is ever reachable from outside your own wifi network.

## Step 5 — Add your members

Go to **Members** and add your students and parents there first — attendance in this system always starts from the member list, not the other way around.

- **Import a list** (fastest for a whole group) — a spreadsheet-exported `.csv`/`.txt`/`.xlsx` file. Click **Import from File** for the exact column format (name, type, address, birthday, and so on).
- **Add one at a time** — the **+ Add Member** form, for filling in a full profile (contact info, birthday, medical/allergy notes) as you go.

Barcode readers here read a person's name directly, so each member's barcode is just their name exactly as it appears on the Members page.

## Step 6 — Set up Attendance

Attendance is built around four rosters that always exist — **Monday Parents**, **Monday Students**, **Wednesday Parents**, **Wednesday Students** — plus a **Class Rosters** tab for any individual classes you set up under **Schedules**. There's no separate "create a roster" step.

For each day/role tab you'll actually use:

1. Click **+ Add Dates** and pick your session dates for that tab. You can always add more later.
2. Click **+ Add Member** to pick people from your existing Member list onto that roster.

If you also set up classes under **Schedules** (teacher, room, hour, and each student's enrollment), that's the faster path for a full class list — enrolling or staffing someone on a class automatically adds them to that class's own roster *and* to their day's Parent/Student roster above, with nothing to do here by hand.

A member showing up in more than one place (a second class, both a Monday and Wednesday roster) just works — there's no need to add them separately per group the way there used to be.

## Step 7 — Print name tags

Since barcodes are just each member's name, if your name tags/lanyards already have a scannable barcode with the person's name on them, they'll work as-is. Otherwise you'll need to produce your own barcode labels (Code128 format) with each member's exact name as it appears on the Members page.

## Step 8 — Set up the two kiosk screens

You need two screens members can walk up to:

| Kiosk | Address |
|---|---|
| Check-In | `/kiosk/checkin` |
| Check-Out | `/kiosk/checkout` |

If both kiosks are on the **same computer** you just started the server on, open each address in its own browser window/tab (e.g. `http://localhost:3000/kiosk/checkin`).

If the second kiosk is a **different device** (a tablet or second laptop) on the same wifi, look at the black terminal window from Step 3 — it prints an address like `http://192.168.1.42:3000`. Type that same address followed by `/kiosk/checkout` into the second device's browser.

For a clean walk-up screen with no browser bars, use full-screen mode: **F11** on Windows/Chromebook, or on an iPad, **Share → Add to Home Screen** so it opens like an app.

A scan only works if today's date is one of that member's roster's session dates — if not, the kiosk says so and stays ready for the next person. After a successful check-in or check-out, the kiosk shows a quick confirmation and then returns to the home page automatically.

## Step 9 — Share the Absence/Late Form

Nothing extra to set up here — every active parent you've added under Members can already be picked on this form, along with their family members (anyone linked to them via **Choose a Family** on the member form).

Send families the link to `/absence` directly (no login needed, and it's not linked from the home page on purpose) — bookmark it or add it to your co-op's newsletter/group chat. A parent picks their own name, then which of their kids (or themselves), a class date from a calendar, and reports an absence or a late arrival in advance. It writes straight into the roster grid you see in the admin dashboard: a red **A** for absent, a yellow **L** for late.

---

## Everyday use

Once it's set up, running a session day is just:

1. Double-click the start script (Step 3) if the computer isn't already running it.
2. Open the check-in and check-out kiosk pages.
3. Members scan in, scan out (students with just their name tag; parents also scan their Setup/Cleanup badge), or you handle any last-minute absences from the admin dashboard.

## Where to run this long-term

- **Simplest:** leave it running on one laptop during sessions (the check-in laptop can double as the server).
- **More permanent:** a small always-on computer (a mini PC or Raspberry Pi) on your co-op's wifi, so nobody has to remember to start anything.
- **Remote access:** a small cloud host (Render, Railway, a basic VPS) if you want check-in/out reachable from outside your building's wifi.

## Backing up your data

Every member, roster, check-in, absence — plus every photo, document, and design image you've uploaded — lives on this computer. The easiest way to back it all up is the **Back Up Now** button on **Settings** (Username/Password tab) — it downloads one file with everything in it, safe to save anywhere (a cloud drive, a USB stick, whatever's easy for you). Do this on a regular basis; if that file is ever lost, so is the history.

If you ever need to restore one, use **Restore** right below it: upload the backup file, then close and reopen the app (Step 3) to finish. This brings back everything exactly as it was at backup time — including uploaded photos and documents.

## Email (through Telnyx)

The site sends email (notifications, the Email Composer, Contact Admins)
through Telnyx, the same company that sends text messages. It costs about
$0.30 per 1,000 emails. Until these steps are done, email is quietly skipped.

1. **Telnyx account.** Log in at portal.telnyx.com. A trial account can only
   email its own owner, so make sure the account is upgraded (paid), the
   same as for texting.
2. **API key.** The site already uses `TELNYX_API_KEY` for texting, and email
   uses the same key. Nothing new is needed here.
3. **Pick the sending address.** Use an address on a domain you own, for
   example `hello@sanfordhomeschoolers.org`. It can't be a Gmail or Yahoo address.
4. **Add the settings in Netlify.** Go to Site configuration, then Environment
   variables, and add:
   - `EMAIL_FROM` - the sending address from step 3 (required). It can also
     include the name, like `Sanford Homeschoolers <hello@sanfordhomeschoolers.org>`
   - `EMAIL_FROM_NAME` - the name people see (optional; default "Sanford Homeschoolers")
   - `EMAIL_REPLY_TO` - where replies go, such as your Gmail inbox (optional)

   Then redeploy the site (Deploys, then Trigger deploy).
5. **Add your domain to Telnyx.** Sign in as Main Admin and go to Settings, then
   Email Setup. Click **Add (your domain) to Telnyx**.
6. **Add the DNS records.** The page now lists about five records. Add each one
   (type, host/name, value) wherever your domain's DNS is managed (GoDaddy,
   Namecheap, Squarespace Domains, Cloudflare, Netlify DNS, ...). If your
   domain already has an SPF record (`v=spf1 ...`), don't add a second one.
   Add `include:spf.telnyx.com` to the existing record instead.
7. **Verify.** Click **Check Verification**. DNS changes can take from a few
   minutes to a few hours; try again later if it says pending.
8. **Test.** Use **Send Test Email** and check that inbox, including the spam folder.

A newly verified domain starts with a lower daily sending limit that Telnyx
raises automatically as it builds sending history.

## Troubleshooting

| Problem | Try this |
|---|---|
| "Barcode not recognized" at the kiosk | Check that the member is listed under **Members**, and that their barcode matches what's shown there (barcodes are just each member's name). |
| "Not scheduled for a roster today" at the kiosk | That member's roster(s) don't include today's date. Add today as a session date from **Attendance** (or their class's **Schedules** hour, if that's how they're enrolled) if that's unexpected. |
| Second kiosk can't reach the system | Make sure both devices are on the same wifi, and use the `http://192.168.x.x:3000` address printed in the terminal window, not `localhost`. |
| Forgot the admin password | Close the server, delete the `data` folder (this erases all data — restore from a backup afterward), then start it again to get a fresh admin account from your `.env` file. |
| Double-clicking the start file does nothing | On Mac, right-click it and choose **Open** the first time (see Step 3). On Windows, make sure the file ends in `.bat`, not `.txt`. |
