# Postcard

A desktop app for Mac and Windows to organize photos, plan posts and publish them to Instagram and
Threads. When nothing is planned for a posting day, it fills the day with a remix or a repost.

- `desktop/` is the app. It works on its own: inbox, posts, calendar, grid, library, results.
- `cloud/` is the online half on Vercel. It does the posting, also with the computers off, and keeps
  both computers in step.

Posting is **off** in a new install: everything is planned and prepared, and nothing goes out until you turn it on in Settings.

## Install

1. Download it from [Releases](https://github.com/lejuanjo/postcard/releases/latest).
   Mac: open the `.dmg` and drag the app to Applications. The app isn't signed with a paid Apple
   certificate, so the first time macOS refuses it: go to System Settings > Privacy & Security and
   press **Open Anyway**. Windows: run the `.exe`, then **More info > Run anyway**.
2. Choose your inbox folder (where you save finished photos).
   The folder can be changed, and more added, at the top of the Inbox. Each computer has its own.

## When something needs you

The app stays in the menu bar (Mac) or near the clock (Windows) and tells you, at the top of the window
and as a system notification, when:

- Instagram or Threads no longer accept the login, or the online half refuses the app;
- the posting schedule has been silent for more than a day, or an approved post is three hours late;
- the nightly captions did not come for two nights while the computer was on;
- a new version of the app is ready. **Update and restart** downloads it, checks it, puts it in place and opens it again.
  Settings > Updates looks for one at any time. Photos, posts and settings stay.

## Setup guide

The app has its own guide that opens the first time, and afterwards under **Settings > Setup** (also in the Help menu). It shows every step, ticks
off what really works, and has a prompt for an AI assistant that can do most of it: it writes the files of the
online half to `Documents/Postcard/online half`, with two new keys in `keys.env`, which it deletes once the app is
connected. Nobody needs access to this repository for that. The guide explains how to get an access token for Instagram and
one for Threads from Meta. They are pasted in the app, checked, and kept encrypted by your own online half; never paste
them into a chat. (`IG_ACCESS_TOKEN`, `THREADS_APP_ID` and `THREADS_APP_SECRET` in the Vercel project still work too.)

## Automatic captions (once on each computer)

Settings > Automatic captions > **Set up the nightly task** opens the Claude app with the request filled in; it makes a
scheduled task for every day at 21:30. **Write captions now** does the same work at any moment. Claude reads `todo.json` in the captions folder and writes its
answers there; the app picks them up. Text you typed yourself is never replaced.

It also describes every photo for people who can't see it (alt text). That goes along to Instagram and
Threads, and older photos keep it when they return as a remix or a repost.

## How a post stays single

- A post is marked "posting" in the database, in one step that fails if anyone else changed it,
  before Instagram is told to publish.
- If Instagram gives no clear answer, the post becomes "Check this" and is never retried by itself.
- One publisher runs at a time, and the daily limit counts unclear posts too.

## Free plan limits it keeps to

- Vercel Blob (1 GB, 2,000 uploads a month): slides are deleted once posted, and backup copies
  stop at 1,200 uploads a month or 900 photos.
- Neon (free compute hours): the app asks for news every 10 minutes while you use it and every
  30 minutes otherwise; idle runs contact nobody.

## Develop

```
cd cloud && pip install -r requirements-dev.txt && python -m pytest     # needs Postgres, TEST_DATABASE_URL
cd desktop && npm ci && npm test && npm run build && npm run e2e        # stand-in Instagram, same Postgres
npm run dist                                                            # installer for this system
```

When the app needs something new from the online half, raise `CODE` in `cloud/organizer/server.py` and
`CLOUD_CODE` in `desktop/shared/alerts.ts` together: the app then says that the online half needs its update.

GitHub Actions runs all of this, builds the installers, and updates an older installed version to the new one on
a real Mac and Windows machine. To release: write what is new in the one line of `desktop/NEWS.txt`, raise the
version in `desktop/package.json` and push to `main`. The apps find the release by themselves.
